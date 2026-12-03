// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Auto-detect form fields on a FLAT (non-interactive) form — the "Prepare a
 * form → Auto-detect" engine. Pure: pixels + text runs in, proposals out (no
 * DOM, no PDF parsing), so it is unit-tested on synthetic bitmaps.
 *
 * Input is a low-DPI grayscale render of one page (the editor renders it via
 * the existing PDFium render path) plus that page's text runs in fractional
 * top-left coordinates (extract.ts). We find:
 *
 *  - fill-in LINES — thin horizontal connected components (rules, underscores
 *    "_____") at least ~half an inch long, with no text sitting on them → a text
 *    field just above the line;
 *  - BOXES — connected components that are a closed rectangle outline with an
 *    empty interior → a checkbox when small and square, a multi-line text field
 *    when tall, otherwise a text field (inside the border).
 *
 * Each proposal gets a LABEL from the nearest text to its left (checkboxes: to
 * the right first) or just above; the label names the field and hints its type
 * ("Date of birth" → date field, "Signature" → signature field). Proposals that
 * overlap an existing form field are dropped.
 */
import type { FieldKind } from './form-fields.ts';

export interface FracRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectRun {
  text: string;
  frac: FracRect;
}

export interface DetectInput {
  /** Luminance 0–255, row-major, `width * height` long. */
  gray: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  /** Page size in points (MediaBox) — thresholds are in points. */
  pageWidthPt: number;
  pageHeightPt: number;
  runs: DetectRun[];
  /** Existing field widgets on this page (fractional) — never propose over them. */
  existing?: FracRect[];
}

export interface FieldProposal extends FracRect {
  kind: FieldKind;
  /** Label text found next to the field ('' when none). */
  label: string;
  source: 'line' | 'box';
}

/** RGBA (canvas ImageData) → luminance. */
export function rgbaToGray(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    const a = rgba[i + 3] / 255;
    // composite on white (transparent page areas are paper)
    const r = rgba[i] * a + 255 * (1 - a);
    const g = rgba[i + 1] * a + 255 * (1 - a);
    const b = rgba[i + 2] * a + 255 * (1 - a);
    out[j] = (r * 299 + g * 587 + b * 114) / 1000;
  }
  return out;
}

interface Comp {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
}

/** 8-connected components of dark pixels. Returns the label map + stats. */
export function components(dark: Uint8Array, width: number, height: number): { labels: Int32Array; comps: Comp[] } {
  const labels = new Int32Array(width * height).fill(-1);
  const comps: Comp[] = [];
  const stack = new Int32Array(width * height);
  for (let start = 0; start < dark.length; start++) {
    if (!dark[start] || labels[start] !== -1) continue;
    const id = comps.length;
    const c: Comp = { minX: width, minY: height, maxX: -1, maxY: -1, count: 0 };
    let sp = 0;
    stack[sp++] = start;
    labels[start] = id;
    while (sp > 0) {
      const p = stack[--sp];
      const x = p % width;
      const y = (p - x) / width;
      c.count++;
      if (x < c.minX) c.minX = x;
      if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y;
      if (y > c.maxY) c.maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          if (dark[q] && labels[q] === -1) {
            labels[q] = id;
            stack[sp++] = q;
          }
        }
      }
    }
    comps.push(c);
  }
  return { labels, comps };
}

/** Split runs around underscore groups ("Name: ____ Date: ____") into the
 *  visible TEXT pieces, positioned by character share of the run's width. */
export function textPieces(runs: DetectRun[]): DetectRun[] {
  const out: DetectRun[] = [];
  for (const r of runs) {
    const t = r.text;
    if (!t.trim()) continue;
    if (!/_{2,}/.test(t)) { out.push(r); continue; }
    const n = t.length;
    const re = /[^_]+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t))) {
      if (!m[0].trim()) continue;
      const a = m.index / n;
      const b = (m.index + m[0].length) / n;
      out.push({ text: m[0], frac: { x: r.frac.x + a * r.frac.w, y: r.frac.y, w: (b - a) * r.frac.w, h: r.frac.h } });
    }
  }
  return out;
}

const area = (r: FracRect) => Math.max(0, r.w) * Math.max(0, r.h);
function overlap(a: FracRect, b: FracRect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Clean label text: drop trailing colons/underscores/asterisks, collapse spaces,
 *  keep the tail of a long run ("Please print your full name" → kept whole up to 48 chars). */
export function cleanLabel(t: string): string {
  let s = t.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/[:*\s]+$/g, '').replace(/^[\s:*]+/, '').trim();
  if (s.length > 48) s = s.slice(s.length - 48).replace(/^\S*\s/, '');
  return s;
}

/** Infer a text-ish field's kind from its label. */
export function kindFromLabel(label: string, base: FieldKind): FieldKind {
  if (base !== 'text') return base;
  if (/\b(signature|sign here|signed by|signed)\b/i.test(label)) return 'signature';
  if (/\b(date|d\.?o\.?b|birth ?day|born)\b/i.test(label)) return 'date';
  return base;
}

/** Detect field proposals on one page. */
export function detectFields(input: DetectInput): FieldProposal[] {
  const { gray, width: W, height: H, pageWidthPt, pageHeightPt } = input;
  const sx = W / pageWidthPt; // px per pt
  const sy = H / pageHeightPt;
  const dark = new Uint8Array(W * H);
  for (let i = 0; i < dark.length; i++) dark[i] = gray[i] < 150 ? 1 : 0;
  const { labels, comps } = components(dark, W, H);
  const pieces = textPieces(input.runs).filter((r) => /[\p{L}\p{N}]/u.test(r.text));
  const toFrac = (x0: number, y0: number, x1: number, y1: number): FracRect => ({ x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H });
  const ptW = (pt: number) => pt / pageWidthPt;
  const ptH = (pt: number) => pt / pageHeightPt;
  const proposals: FieldProposal[] = [];

  for (let id = 0; id < comps.length; id++) {
    const c = comps[id];
    const w = c.maxX - c.minX + 1;
    const h = c.maxY - c.minY + 1;
    const wPt = w / sx;
    const hPt = h / sy;

    // ── Fill-in line: thin, long, mostly solid ─────────────────────────────
    if (hPt <= 3.2 && wPt >= 36 && c.count >= w * 0.8) {
      const lineTop = c.minY / H;
      const x = c.minX / W;
      const lw = w / W;
      // Text sitting ON the line (underlined words) → not a field.
      const band: FracRect = { x, y: lineTop - ptH(12), w: lw, h: ptH(12) };
      const onLine = pieces.some((p) => overlap(p.frac, band) > area(band) * 0.25 && p.frac.y + p.frac.h > lineTop - ptH(4));
      if (onLine) continue;
      // Field height: up to 18pt, limited by text just above that spans the line.
      let room = ptH(20);
      for (const p of pieces) {
        const hOver = Math.min(p.frac.x + p.frac.w, x + lw) - Math.max(p.frac.x, x);
        if (hOver < Math.min(p.frac.w, lw) * 0.3) continue;
        const bottom = p.frac.y + p.frac.h;
        if (bottom <= lineTop + ptH(1) && lineTop - bottom < room) room = lineTop - bottom;
      }
      if (room < ptH(9)) continue; // a rule under a heading, not a blank to fill in
      const fh = Math.min(ptH(18), room - ptH(1.5));
      proposals.push({ kind: 'text', x, y: lineTop - fh, w: lw, h: fh, label: '', source: 'line' });
      continue;
    }

    // ── Box: closed rectangle outline, empty interior ──────────────────────
    if (wPt < 7 || hPt < 7) continue;
    if (w > W * 0.9 && h > H * 0.9) continue; // page frame
    const perim = 2 * (w + h);
    if (c.count < perim * 0.85) continue; // open shape / glyph
    // Border thickness from the left edge's middle row.
    const midRow = Math.floor((c.minY + c.maxY) / 2);
    let t = 0;
    while (t < w / 2 && labels[midRow * W + c.minX + t] === id) t++;
    if (t === 0 || t > Math.max(3, 3 * sx)) continue;
    // Interior (inset past the border) must hold none of this component's pixels.
    const inset = t + 1;
    let inner = 0;
    for (let y = c.minY + inset; y <= c.maxY - inset; y++) {
      const row = y * W;
      for (let x2 = c.minX + inset; x2 <= c.maxX - inset; x2++) if (labels[row + x2] === id) inner++;
    }
    if (inner > c.count * 0.04) continue; // a grid/table or a filled shape
    // All four edges must be (nearly) solid → a closed box, not a bracket.
    const edgeCover = (fn: (k: number) => number, n: number) => {
      let on = 0;
      for (let k = 0; k < n; k++) if (labels[fn(k)] === id) on++;
      return on / n;
    };
    const top = edgeCover((k) => c.minY * W + c.minX + k, w);
    const bot = edgeCover((k) => c.maxY * W + c.minX + k, w);
    const lft = edgeCover((k) => (c.minY + k) * W + c.minX, h);
    const rgt = edgeCover((k) => (c.minY + k) * W + c.maxX, h);
    if (Math.min(top, bot, lft, rgt) < 0.9) continue;
    const r = toFrac(c.minX + t, c.minY + t, c.maxX + 1 - t, c.maxY + 1 - t);
    // A box mostly filled with text is a callout/frame, not a blank.
    const textIn = pieces.reduce((a, p) => a + overlap(p.frac, r), 0);
    if (textIn > area(r) * 0.2) continue;
    const square = wPt / hPt > 0.7 && wPt / hPt < 1.4;
    const kind: FieldKind = square && Math.max(wPt, hPt) <= 24 ? 'checkbox' : hPt >= 40 ? 'multiline' : 'text';
    if (kind !== 'checkbox' && hPt < 10) continue;
    proposals.push({ kind, ...r, label: '', source: 'box' });
  }

  // Lines inside a detected box (a box's own baseline guide) → keep the box.
  const boxes = proposals.filter((p) => p.source === 'box');
  let out = proposals.filter((p) => p.source === 'box' || !boxes.some((b) => overlap(b, p) > area(p) * 0.5));

  // Never propose over an existing field.
  const existing = input.existing ?? [];
  out = out.filter((p) => !existing.some((e) => overlap(e, p) > Math.min(area(e), area(p)) * 0.3));

  // Labels.
  for (const p of out) {
    const cy = p.y + p.h / 2;
    const sameRow = (r: FracRect) => {
      const top = Math.max(r.y, p.y - ptH(6));
      const bottom = Math.min(r.y + r.h, p.y + p.h + ptH(6));
      return bottom > top && Math.abs(r.y + r.h / 2 - cy) < Math.max(p.h, r.h) * 0.9 + ptH(3);
    };
    const left = pieces
      .filter((r) => r.frac.x + r.frac.w / 2 < p.x && r.frac.x + r.frac.w <= p.x + ptW(14) && p.x - (r.frac.x + r.frac.w) < ptW(220) && sameRow(r.frac))
      .sort((a, b) => b.frac.x + b.frac.w - (a.frac.x + a.frac.w))[0];
    const right = pieces
      .filter((r) => r.frac.x >= p.x + p.w - ptW(2) && r.frac.x - (p.x + p.w) < ptW(40) && sameRow(r.frac))
      .sort((a, b) => a.frac.x - b.frac.x)[0];
    const above = pieces
      .filter((r) => {
        const bottom = r.frac.y + r.frac.h;
        const hOver = Math.min(r.frac.x + r.frac.w, p.x + p.w) - Math.max(r.frac.x, p.x);
        return bottom <= p.y + ptH(2) && p.y - bottom < ptH(24) && hOver > 0;
      })
      .sort((a, b) => b.frac.y + b.frac.h - (a.frac.y + a.frac.h))[0];
    const pick = p.kind === 'checkbox' ? right ?? left : left ?? above;
    p.label = pick ? cleanLabel(pick.text) : '';
    p.kind = kindFromLabel(p.label, p.kind);
  }

  // Reading order: rows top→bottom, then left→right.
  out.sort((a, b) => (Math.abs(a.y - b.y) < ptH(4) ? a.x - b.x : a.y - b.y));
  return out;
}
