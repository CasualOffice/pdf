// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * Geometry of a text run for the Edit-text tool — pure, no PDFium / DOM
 * (unit-tested in tools/render-parity/verify-textedit-geom.test.ts).
 *
 * A PDF text object is placed by a matrix [a b c d e f] (text matrix × CTM, as
 * PDFium reports it; horizontal scaling Tz is folded into a/b, text rise Ts
 * into e/f). Rotated, skewed and stretched text therefore needs no special
 * case: everything is expressed in the run's own FRAME —
 *   u = distance along the baseline (direction (a, b)),
 *   v = distance perpendicular to it (up, for upright text),
 * measured from the run's pen origin. For upright text u = x - x0, v = y - y0.
 */

export type Matrix = [number, number, number, number, number, number];

export interface MatrixInfo {
  /** Rotation of the baseline, degrees counter-clockwise (PDF space). */
  angle: number;
  /** Unit baseline direction (page space). */
  dir: [number, number];
  /** Unit "up" direction, perpendicular to the baseline. */
  up: [number, number];
  /** Length of (a, b): horizontal scale (Tz × CTM). */
  hscale: number;
  /** Length of (c, d): vertical scale — rendered size = design size × vscale. */
  vscale: number;
  /** True for axis-aligned, unskewed, unmirrored text with a ≈ d. */
  upright: boolean;
}

export function matrixInfo(m: Matrix): MatrixInfo {
  const [a, b, c, d] = m;
  const hscale = Math.hypot(a, b) || 1;
  const vscale = Math.hypot(c, d) || 1;
  const dir: [number, number] = [a / hscale, b / hscale];
  const up: [number, number] = [-dir[1], dir[0]];
  const angle = (Math.atan2(b, a) * 180) / Math.PI;
  const upright = Math.abs(b) < 1e-3 * hscale && Math.abs(c) < 1e-3 * vscale && a > 0 && d > 0;
  return { angle, dir, up, hscale, vscale, upright };
}

/**
 * CSS `transform` for the inline editor: the run's matrix with the font size
 * (vscale) divided out — the editor already sets font-size = rendered size —
 * mapped from PDF's y-up page space to CSS's y-down. Apply with
 * `transform-origin` at the baseline origin. Identity for upright text.
 */
export function editorTransform(m: Matrix): string | null {
  const [a, b, c, d] = m;
  const k = Math.hypot(c, d) || 1;
  const v = [a / k, -b / k, -c / k, d / k].map((x) => (Math.abs(x) < 1e-6 ? 0 : +x.toFixed(6)));
  if (Math.abs(v[0] - 1) < 1e-4 && Math.abs(v[1]) < 1e-4 && Math.abs(v[2]) < 1e-4 && Math.abs(v[3] - 1) < 1e-4) return null;
  return `matrix(${v[0]}, ${v[1]}, ${v[2]}, ${v[3]}, 0, 0)`;
}

/** Project a page point into a frame (origin + unit baseline direction). */
export function toFrame(p: [number, number], origin: [number, number], dir: [number, number]): [number, number] {
  const x = p[0] - origin[0];
  const y = p[1] - origin[1];
  return [x * dir[0] + y * dir[1], -x * dir[1] + y * dir[0]];
}

/** Frame point back to page space. */
export function fromFrame(u: number, v: number, origin: [number, number], dir: [number, number]): [number, number] {
  return [origin[0] + u * dir[0] - v * dir[1], origin[1] + u * dir[1] + v * dir[0]];
}

/** u/v extent of a set of page points in a frame. */
export function frameBox(points: [number, number][], origin: [number, number], dir: [number, number]): { u0: number; u1: number; v0: number; v1: number } {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of points) {
    const [u, v] = toFrame(p, origin, dir);
    u0 = Math.min(u0, u); u1 = Math.max(u1, u);
    v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  return { u0, u1, v0, v1 };
}

export type DecorationKind = 'underline' | 'strike' | 'overline' | 'background';

/** A vector path that decorates a run (underline, strike-through, overline, highlight box). */
export interface Decoration {
  kind: DecorationKind;
  /** PDFium page-object index of the path. */
  index: number;
  /** CSS colour. */
  color: string;
  /** Line thickness in PDF points (backgrounds: their height). */
  thickness: number;
  /** Centre distance from the baseline, points (positive = up). */
  offset: number;
  /** Extent along the baseline in the run frame. */
  u0: number;
  u1: number;
}

/**
 * Classify a path (its extent in the run frame) as a decoration of a run, or
 * null. `em` = the run's rendered font size; `runU` = the run's glyph extent.
 * `stroked` paths are lines whose thickness is the stroke width; `before` =
 * the path is painted before the run's text (a background must be).
 */
export function classifyDecoration(
  box: { u0: number; u1: number; v0: number; v1: number },
  opts: { em: number; runU: [number, number]; strokeWidth: number; stroked: boolean; filled: boolean; before: boolean },
): { kind: DecorationKind; thickness: number; offset: number } | null {
  const { em } = opts;
  const len = box.u1 - box.u0;
  if (len < 0.3 * em) return null;
  // Must sit along the run: mostly overlapping it, not running far beyond.
  const ov = Math.min(box.u1, opts.runU[1]) - Math.max(box.u0, opts.runU[0]);
  if (ov < 0.6 * len && ov < 0.6 * (opts.runU[1] - opts.runU[0])) return null;
  if (box.u0 < opts.runU[0] - em || box.u1 > opts.runU[1] + em) return null;
  const h = box.v1 - box.v0;
  const thickness = opts.stroked && h < 0.05 * em ? opts.strokeWidth : h;
  const centre = (box.v0 + box.v1) / 2;
  if (thickness > 0 && thickness <= 0.2 * em) {
    if (centre >= -0.4 * em && centre <= 0.08 * em) return { kind: 'underline', thickness, offset: centre };
    if (centre >= 0.15 * em && centre <= 0.5 * em) return { kind: 'strike', thickness, offset: centre };
    if (centre >= 0.62 * em && centre <= 1.15 * em) return { kind: 'overline', thickness, offset: centre };
    return null;
  }
  // A highlight / background box behind the glyphs.
  if (opts.filled && opts.before && box.v0 <= 0.05 * em && box.v1 >= 0.55 * em && h <= 2.2 * em) {
    return { kind: 'background', thickness: h, offset: centre };
  }
  return null;
}

/**
 * Where a position along the baseline moves to after an edit that replaced the
 * glyphs between `start` and `oldEnd` with new glyphs ending at `newEnd`, and
 * shifted everything after by `dx`: unchanged before, stretched inside, shifted
 * after.
 */
export function mapU(u: number, start: number, oldEnd: number, newEnd: number, dx: number, eps = 0.01): number {
  if (u <= start + eps) return u;
  if (u <= oldEnd + eps) return oldEnd - start > eps ? start + ((u - start) * (newEnd - start)) / (oldEnd - start) : newEnd;
  return u + dx;
}

/**
 * Affine map (PDFium FPDFPageObj_Transform order a b c d e f) that stretches a
 * decoration from [u0, u1] to [n0, n1] along the baseline `dir`, keeping its
 * thickness and its distance from the baseline.
 */
export function stretchAlong(dir: [number, number], origin: [number, number], u0: number, u1: number, n0: number, n1: number): Matrix {
  const s = u1 - u0 > 1e-6 ? (n1 - n0) / (u1 - u0) : 1;
  const [dx, dy] = dir;
  // A = s·d dᵀ + p pᵀ  with p = (−dy, dx)
  const A00 = s * dx * dx + dy * dy;
  const A01 = (s - 1) * dx * dy;
  const A11 = s * dy * dy + dx * dx;
  const P0 = fromFrame(u0, 0, origin, dir);
  const P1 = fromFrame(n0, 0, origin, dir);
  const e = P1[0] - (A00 * P0[0] + A01 * P0[1]);
  const f = P1[1] - (A01 * P0[0] + A11 * P0[1]);
  return [A00, A01, A01, A11, e, f];
}

/** CSS text-decoration for a span's decorations (inline-editor display). */
export function decorationCss(decos: Pick<Decoration, 'kind' | 'color' | 'thickness' | 'offset'>[], pxPerPt: number): Record<string, string> {
  const lines = decos.filter((d) => d.kind !== 'background');
  const bg = decos.find((d) => d.kind === 'background');
  const css: Record<string, string> = {};
  if (lines.length) {
    const kinds = [...new Set(lines.map((d) => (d.kind === 'strike' ? 'line-through' : d.kind)))];
    css['text-decoration-line'] = kinds.join(' ');
    css['text-decoration-color'] = lines[0].color;
    css['text-decoration-thickness'] = `${Math.max(1, lines[0].thickness * pxPerPt).toFixed(2)}px`;
    css['text-decoration-skip-ink'] = 'none';
    const ul = lines.find((d) => d.kind === 'underline');
    // text-underline-offset is measured from the baseline (down = positive).
    if (ul) css['text-underline-offset'] = `${Math.max(0, (-ul.offset - ul.thickness / 2) * pxPerPt).toFixed(2)}px`;
  }
  if (bg) css['background-color'] = bg.color;
  return css;
}
