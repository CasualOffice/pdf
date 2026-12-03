// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Ink eraser geometry. An INK annotation's `inkList` is a list of strokes, each
 * a polyline of points (PDF points, top-left origin as EmbedPDF reports them).
 *
 *  - `partial` erasing removes only what the eraser disc touches and SPLITS a
 *    stroke where it was cut (one stroke → two), like Acrobat / GoodNotes;
 *  - `stroke` erasing removes every stroke the disc touches, whole.
 *
 * Segments are densified before cutting so a fast, sparse stroke is still cut
 * where the eraser crosses it (not only at its recorded points). Pure.
 */

export interface InkPt {
  x: number;
  y: number;
}
export interface InkStroke {
  points: InkPt[];
}
export type EraseMode = 'partial' | 'stroke';

const d2 = (a: InkPt, b: InkPt) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

/** Squared distance from p to segment ab. */
export function segDist2(p: InkPt, a: InkPt, b: InkPt): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 === 0) return d2(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2));
  return d2(p, { x: a.x + t * vx, y: a.y + t * vy });
}

/** True when the disc (c, r) touches the stroke anywhere along its path. */
export function strokeHit(stroke: InkStroke, c: InkPt, r: number): boolean {
  const pts = stroke.points;
  const r2 = r * r;
  if (pts.length === 1) return d2(pts[0], c) <= r2;
  for (let i = 1; i < pts.length; i++) if (segDist2(c, pts[i - 1], pts[i]) <= r2) return true;
  return false;
}

/** Insert points so no segment is longer than `step`. */
export function densify(pts: readonly InkPt[], step: number): InkPt[] {
  if (pts.length < 2 || step <= 0) return pts.slice();
  const out: InkPt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const n = Math.ceil(Math.sqrt(d2(a, b)) / step);
    for (let k = 1; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
    out.push(b);
  }
  return out;
}

/**
 * Erase with a disc of radius `r` at `c`. Returns the new stroke list and
 * whether anything changed (callers skip a no-op update). Fragments shorter
 * than two points are dropped (nothing left to draw).
 */
export function eraseInk(strokes: readonly InkStroke[], c: InkPt, r: number, mode: EraseMode): { strokes: InkStroke[]; changed: boolean } {
  const out: InkStroke[] = [];
  let changed = false;
  const r2 = r * r;
  for (const s of strokes) {
    if (!strokeHit(s, c, r)) {
      out.push(s);
      continue;
    }
    changed = true;
    if (mode === 'stroke') continue;
    const dense = densify(s.points, Math.max(0.5, r / 3));
    let run: InkPt[] = [];
    for (const p of dense) {
      if (d2(p, c) <= r2) {
        if (run.length >= 2) out.push({ points: run });
        run = [];
      } else run.push(p);
    }
    if (run.length >= 2) out.push({ points: run });
  }
  return { strokes: out, changed };
}

/** Bounding rect of every stroke, padded by half the stroke width. */
export function inkBounds(strokes: readonly InkStroke[], strokeWidth: number): { origin: InkPt; size: { width: number; height: number } } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) for (const p of s.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return null;
  const pad = strokeWidth / 2;
  return { origin: { x: minX - pad, y: minY - pad }, size: { width: maxX - minX + 2 * pad, height: maxY - minY + 2 * pad } };
}
