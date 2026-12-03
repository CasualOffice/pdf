// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * "Convert scanned PDF → editable PDF" — the pure geometry / style math (no
 * DOM, no PDF), unit-tested in Node (tools/render-parity/verify-scan-editable.test.ts).
 *
 *  - `splitWords`: a recognised line → words with horizontal extents. The CTC
 *    alignment gives each character's time steps (≈ its x on the line); the
 *    boundary between two words is then snapped to the widest ink-free column
 *    run between them (the real inter-word gap), and each word is tightened to
 *    its own ink. Without CTC positions (older callers) the line is split by
 *    character proportion + ink gaps.
 *  - `estimateSlant`: italic detection — the shear that makes the strokes most
 *    vertical (sharpest column projection of the ink).
 *  - `ruleMask`: long straight ink runs inside a line's crop (table rules,
 *    box edges) — never erased, they aren't text.
 *  - `fitHorizontal`: horizontal scale (Tz) that fits a face's natural width
 *    to the scanned ink width, bounded so a misread can't produce absurd text.
 *  - `tjAdjust`: the TJ kerning number that moves the pen from where the font
 *    leaves it to where the next scanned word starts.
 */

export interface LineChar { c: string; x0: number; x1: number; p: number }
export interface LineIn { text: string; score: number; x: number; w: number; chars?: LineChar[] }

export interface WordBox {
  text: string;
  /** Left / right extent on the page image (px). */
  x0: number;
  x1: number;
  /** Mean character probability (the line score without CTC positions). */
  score: number;
}

/** Word tokens of `text` with their [start, end) character indices. */
export function wordTokens(text: string): { text: string; s: number; e: number }[] {
  // Indexed by code point so it lines up with `chars` (one entry per character).
  const cps = Array.from(text);
  const out: { text: string; s: number; e: number }[] = [];
  let s = -1;
  for (let i = 0; i <= cps.length; i++) {
    const sp = i === cps.length || /\s/.test(cps[i]);
    if (!sp && s < 0) s = i;
    if (sp && s >= 0) { out.push({ text: cps.slice(s, i).join(''), s, e: i }); s = -1; }
  }
  return out;
}

/**
 * Split a line into words. `inkCols` (optional) = ink pixel count per image
 * column starting at `colX0` — used to snap boundaries to real gaps and to
 * tighten each word to its ink.
 */
export function splitWords(line: LineIn, inkCols?: ArrayLike<number> | null, colX0 = Math.floor(line.x)): WordBox[] {
  const toks = wordTokens(line.text);
  if (!toks.length) return [];
  const n = Array.from(line.text).length;
  const chars = line.chars && line.chars.length === n ? line.chars : null;
  const center = (k: number) => (chars ? (chars[k].x0 + chars[k].x1) / 2 : line.x + (line.w * (k + 0.5)) / n);
  const L = line.x;
  const R = line.x + line.w;
  const colAt = (x: number) => Math.round(x) - colX0;
  const ink = (x: number) => {
    if (!inkCols) return 1;
    const c = colAt(x);
    return c >= 0 && c < inkCols.length ? inkCols[c] : 0;
  };
  // Boundaries between consecutive words.
  const bounds: number[] = [];
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = center(toks[i].e - 1);
    const b = center(toks[i + 1].s);
    let split = (a + b) / 2;
    if (inkCols && b > a) {
      // Widest run of ink-free columns between the two words' last / first glyph.
      let best = 0, bestMid = split, run = 0, runStart = 0;
      for (let x = Math.ceil(a); x <= Math.floor(b) + 1; x++) {
        const empty = x <= Math.floor(b) && ink(x) === 0;
        if (empty) { if (!run) runStart = x; run++; }
        else if (run) {
          if (run > best) { best = run; bestMid = runStart + (run - 1) / 2; }
          run = 0;
        }
      }
      if (best > 0) split = bestMid;
    }
    bounds.push(Math.max(L, Math.min(R, split)));
  }
  const words: WordBox[] = [];
  for (let i = 0; i < toks.length; i++) {
    let x0 = i ? bounds[i - 1] : L;
    let x1 = i < bounds.length ? bounds[i] : R;
    if (inkCols) {
      // Tighten to the word's own ink.
      let a = Math.ceil(x0), b = Math.floor(x1);
      while (a < b && ink(a) === 0) a++;
      while (b > a && ink(b) === 0) b--;
      if (b > a) { x0 = a; x1 = b + 1; }
    }
    const t = toks[i];
    const score = chars ? chars.slice(t.s, t.e).reduce((s, c) => s + c.p, 0) / (t.e - t.s) : line.score;
    words.push({ text: t.text, x0, x1, score });
  }
  return words;
}

/** Column ink projection of a crop mask (W×H) restricted to rows [y0, y1). */
export function columnInk(mask: ArrayLike<number>, W: number, H: number, y0 = 0, y1 = H): Uint32Array {
  const cols = new Uint32Array(W);
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) for (let x = 0; x < W; x++) if (mask[y * W + x]) cols[x]++;
  return cols;
}

/**
 * Ink extent of a crop mask (W×H) inside the rect [x0,x1)×[y0,y1) — the
 * line's OWN box, so neighbouring lines' ascenders / descenders in the padding
 * don't count — ignoring rows that are mostly ink (a rule through the box).
 * End-exclusive, crop coordinates; null when there's no ink.
 */
export function inkExtent(mask: ArrayLike<number>, W: number, H: number, x0: number, y0: number, x1: number, y1: number): { x0: number; y0: number; x1: number; y1: number } | null {
  const ax = Math.max(0, Math.floor(x0)), bx = Math.min(W, Math.ceil(x1));
  const ay = Math.max(0, Math.floor(y0)), by = Math.min(H, Math.ceil(y1));
  const count = new Array(Math.max(0, by - ay)).fill(0);
  const lo = new Array(count.length).fill(W), hi = new Array(count.length).fill(-1);
  for (let y = ay; y < by; y++) {
    let n = 0, l = -1, r = -1;
    for (let x = ax; x < bx; x++) if (mask[y * W + x]) { n++; if (l < 0) l = x; r = x; }
    if (!n || n > 0.6 * (bx - ax)) continue;
    count[y - ay] = n; lo[y - ay] = l; hi[y - ay] = r;
  }
  // The line's own glyphs are the heaviest band of inked rows; a neighbour's
  // descender / ascender tips poking into the box are a separate, light band.
  const tol = Math.max(2, Math.round((by - ay) * 0.08));
  let best: { a: number; b: number; ink: number } | null = null;
  for (let y = 0; y < count.length;) {
    if (!count[y]) { y++; continue; }
    const a = y;
    let b = y, ink = 0, gap = 0;
    for (let k = y; k < count.length; k++) {
      if (count[k]) { b = k; ink += count[k]; gap = 0; } else if (++gap > tol) break;
    }
    if (!best || ink > best.ink) best = { a, b, ink };
    y = b + 1;
  }
  if (!best) return null;
  let left = W, right = -1;
  for (let k = best.a; k <= best.b; k++) if (count[k]) { if (lo[k] < left) left = lo[k]; if (hi[k] > right) right = hi[k]; }
  return { x0: left, y0: ay + best.a, x1: right + 1, y1: ay + best.b + 1 };
}

/**
 * Italic slant of the ink in a crop mask: the shear s (x' = x + s·(H−1−y))
 * that maximises Σ column² (vertical strokes stack into sharp columns).
 * Returns the best shear and whether it is confidently italic.
 */
export function estimateSlant(mask: ArrayLike<number>, W: number, H: number): { shear: number; italic: boolean } {
  let total = 0;
  for (let i = 0; i < W * H; i++) total += mask[i] ? 1 : 0;
  if (total < 60 || H < 8) return { shear: 0, italic: false };
  const score = (s: number) => {
    const off = Math.ceil(Math.abs(s) * H) + 1;
    const cols = new Float64Array(W + 2 * off);
    for (let y = 0; y < H; y++) {
      const dx = s * (H - 1 - y);
      for (let x = 0; x < W; x++) if (mask[y * W + x]) cols[Math.round(x - dx) + off]++;
    }
    let q = 0;
    for (let i = 0; i < cols.length; i++) q += cols[i] * cols[i];
    return q;
  };
  let best = 0, bestQ = score(0);
  const q0 = bestQ;
  for (let s = -0.15; s <= 0.45 + 1e-9; s += 0.03) {
    const q = score(s);
    if (q > bestQ) { bestQ = q; best = s; }
  }
  return { shear: best, italic: best >= 0.12 && bestQ > q0 * 1.12 };
}

/**
 * Pixels of a crop mask that belong to straight rules, not glyphs: horizontal
 * ink runs longer than `maxGlyphW`, and vertical runs that cross the whole crop
 * (a glyph never touches both padded edges). Dilated by `halo` so the rule's
 * anti-aliased edge is kept too.
 */
export function ruleMask(mask: ArrayLike<number>, W: number, H: number, maxGlyphW: number, halo = 1): Uint8Array {
  const rule = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let run = 0;
    for (let x = 0; x <= W; x++) {
      if (x < W && mask[y * W + x]) run++;
      else {
        if (run > maxGlyphW) for (let k = x - run; k < x; k++) rule[y * W + k] = 1;
        run = 0;
      }
    }
  }
  for (let x = 0; x < W; x++) {
    let run = 0;
    for (let y = 0; y <= H; y++) {
      if (y < H && mask[y * W + x]) run++;
      else {
        if (run >= H - 1) for (let k = y - run; k < y; k++) rule[k * W + x] = 1;
        run = 0;
      }
    }
  }
  if (halo <= 0) return rule;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!rule[y * W + x]) continue;
    for (let dy = -halo; dy <= halo; dy++) for (let dx = -halo; dx <= halo; dx++) {
      const ax = x + dx, ay = y + dy;
      if (ax >= 0 && ay >= 0 && ax < W && ay < H) out[ay * W + ax] = 1;
    }
  }
  return out;
}

/** Horizontal scale (percent, PDF Tz) that stretches `naturalW` to `inkW`, bounded. */
export function fitHorizontal(inkW: number, naturalW: number, min = 50, max = 200): number {
  if (!(inkW > 0) || !(naturalW > 0)) return 100;
  return Math.min(max, Math.max(min, (inkW / naturalW) * 100));
}

/**
 * TJ adjustment (thousandths of text space) that moves the pen by `deltaPt`
 * (positive = right) at `fontSize` and horizontal scale `tz` (percent).
 * In a TJ array a number n displaces by −n/1000 · Tfs · Th.
 */
export function tjAdjust(deltaPt: number, fontSize: number, tz: number): number {
  return Math.round((-deltaPt * 1000 * 100) / (fontSize * tz));
}

/**
 * Bold per line from stroke-width / size ratios: bold when clearly heavy in
 * absolute terms (≥ 0.14, legible size), or clearly heavier than the page's
 * body text (≥ 1.3 × the median ratio) — scans blur strokes, so the page itself
 * is the best reference. Lines under 16 px can't be measured reliably.
 */
export function boldFlags(ratios: number[], sizesPx: number[], minSizePx = 16): boolean[] {
  const valid = ratios.filter((r, i) => r > 0 && sizesPx[i] >= minSizePx).sort((a, b) => a - b);
  const med = valid.length ? valid[valid.length >> 1] : 0;
  return ratios.map((r, i) => r > 0 && sizesPx[i] >= minSizePx && (r >= 0.14 || (valid.length >= 3 && r >= med * 1.3 && r >= 0.085)));
}

/** Bold from stroke width: median stem / font size (as scan-erase's read-back). */
export function isBold(stemPx: number, sizePx: number, ratio = 0.14, minSizePx = 16): boolean {
  return stemPx > 0 && sizePx >= minSizePx && stemPx / sizePx >= ratio;
}
