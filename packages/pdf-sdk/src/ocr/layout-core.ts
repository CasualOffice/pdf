// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * "Recreate as digital document" — page normalisation + layout analysis math.
 * Pure (no DOM / PDF / ONNX), unit-tested in Node
 * (tools/render-parity/verify-scan-editable.test.ts).
 *
 * Everything works in the pixel space of one NORMALISED page image (upright,
 * perspective-corrected, deskewed), y down.
 *
 *  - `estimateSkew`: projection-profile deskew (the angle whose row histogram
 *    of ink is sharpest — text lines collapse into peaks).
 *  - `findRules` / `findTables`: long straight ink runs → rule segments; a set
 *    of crossing horizontal + vertical rules → a ruled table grid.
 *  - `components`: connected ink blobs (8-connected) → figures (signatures,
 *    stamps, logos, photos) and bullet dots.
 *  - `mergeRowItems`: OCR boxes on one baseline separated by a small gap (a
 *    bullet and its text, words split by the detector) → one line.
 *  - `xyCut`: recursive XY-cut over line / figure / table boxes, cutting at the
 *    widest whitespace gap first → reading order that handles columns.
 *  - `buildBlocks`: header / footer, headings, paragraphs (soft wraps joined,
 *    line-end hyphens removed), list items (bullets / numbers), alignment
 *    (left / centre / right / justified), first-line indent.
 *  - `wrapWords`: greedy line breaking for re-typesetting.
 *  - `pageNumberOf` / `orderByPageNumbers`: put photos back in page order.
 *  - `spreadSplit`: a two-page spread → its gutter.
 */

export interface Box { x0: number; y0: number; x1: number; y1: number }
export interface LWord extends Box { text: string; score: number }
export interface LLine extends Box {
  text: string;
  words: LWord[];
  score: number;
  /** Font size in px (calibrated to the ink). */
  size: number;
  /** Baseline y (px). */
  base: number;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  color: [number, number, number];
  /** A bullet glyph (graphic dot) sits just left of the line. */
  bullet?: boolean;
}
export interface Segment extends Box { dir: 'h' | 'v' }
export interface TableGrid extends Box {
  /** Column / row boundaries (px, ascending). */
  xs: number[];
  ys: number[];
  /** Lines per cell: cells[row][col]. */
  cells: LLine[][][];
  /** Found from the text layout (no ruling, or only some) rather than a ruled grid. */
  inferred?: boolean;
  /** Draw cell borders when recreating (default on). */
  gridLines?: boolean;
  /** The first row is a header row. */
  header?: boolean;
  /** Per-column alignment (numbers right). */
  align?: ('left' | 'right')[];
}
export type Align = 'left' | 'center' | 'right' | 'justify';
export interface TextBlock {
  kind: 'paragraph' | 'heading' | 'list-item' | 'header' | 'footer';
  lines: LLine[];
  box: Box;
  /** The column the block flows in (its wrap width). */
  col: Box;
  align: Align;
  /** Heading level (1 = biggest). */
  level?: number;
  /** List marker ('•', '1.', 'a)'). */
  marker?: string;
  /** Hanging indent of a list item's text from its marker (px). */
  textX?: number;
  /** First-line indent (px). */
  indent: number;
  /** Paragraph text: soft wraps joined, hyphens removed. */
  text: string;
  /** The same text as tokens with their recognition scores. */
  tokens: Token[];
  size: number;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  color: [number, number, number];
  /** Median baseline pitch (px), 0 for one line. */
  pitch: number;
}
export type Block =
  | TextBlock
  | { kind: 'table'; box: Box; grid: TableGrid }
  | { kind: 'figure'; box: Box; index: number }
  | { kind: 'rule'; box: Box };

export const median = (a: number[]): number => {
  if (!a.length) return 0;
  const s = a.slice().sort((p, q) => p - q);
  return s[s.length >> 1];
};
const w = (b: Box) => b.x1 - b.x0;
const h = (b: Box) => b.y1 - b.y0;
const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
export const boxOf = (bs: Box[]): Box => bs.reduce((u, b) => union(u, b), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const vOverlap = (a: Box, b: Box) => Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const hOverlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
export const intersects = (a: Box, b: Box) => hOverlap(a, b) > 0 && vOverlap(a, b) > 0;

// ── Deskew ──────────────────────────────────────────────────────────────────

/**
 * Skew angle (degrees, positive = text rises to the right → rotate the image
 * by −angle... we return the angle the TEXT is rotated by, clockwise-positive
 * in image space) of an ink mask, from −maxDeg..maxDeg. 0 when unsure.
 */
export function estimateSkew(mask: ArrayLike<number>, W: number, H: number, maxDeg = 8): number {
  const pts: number[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 120000)));
  for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (mask[y * W + x]) pts.push(x, y);
  if (pts.length < 400) return 0;
  const score = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    const s = Math.sin(a), c = Math.cos(a);
    const rows = new Float64Array(H + W + 2);
    const off = W;
    for (let i = 0; i < pts.length; i += 2) {
      // Rotate the point by −deg: a line tilted by +deg becomes horizontal.
      const y = -pts[i] * s + pts[i + 1] * c;
      rows[Math.round(y) + off]++;
    }
    let q = 0;
    for (let i = 0; i < rows.length; i++) q += rows[i] * rows[i];
    return q;
  };
  let best = 0, bestQ = score(0);
  const q0 = bestQ;
  for (let d = -maxDeg; d <= maxDeg + 1e-9; d += 0.5) {
    const q = score(d);
    if (q > bestQ) { bestQ = q; best = d; }
  }
  for (let d = best - 0.5; d <= best + 0.5 + 1e-9; d += 0.1) {
    const q = score(d);
    if (q > bestQ) { bestQ = q; best = d; }
  }
  // Must be a clear improvement over "already straight".
  return bestQ > q0 * 1.03 ? Math.round(best * 10) / 10 : 0;
}

// ── Rules, tables, components ───────────────────────────────────────────────

/** Long straight runs of ink: horizontal runs ≥ minH, vertical runs ≥ minV; merged across adjacent rows/columns. */
export function findRules(mask: ArrayLike<number>, W: number, H: number, minH: number, minV: number): Segment[] {
  const raw: Segment[] = [];
  for (let y = 0; y < H; y++) {
    let run = 0;
    for (let x = 0; x <= W; x++) {
      if (x < W && mask[y * W + x]) run++;
      else { if (run >= minH) raw.push({ dir: 'h', x0: x - run, x1: x, y0: y, y1: y + 1 }); run = 0; }
    }
  }
  for (let x = 0; x < W; x++) {
    let run = 0;
    for (let y = 0; y <= H; y++) {
      if (y < H && mask[y * W + x]) run++;
      else { if (run >= minV) raw.push({ dir: 'v', x0: x, x1: x + 1, y0: y - run, y1: y }); run = 0; }
    }
  }
  // Merge thick rules (adjacent parallel runs that overlap).
  const out: Segment[] = [];
  for (const s of raw) {
    const m = out.find((o) => o.dir === s.dir && (s.dir === 'h'
      ? s.y0 <= o.y1 + 1 && s.y1 >= o.y0 - 1 && hOverlap(o, s) > 0.5 * Math.min(w(o), w(s))
      : s.x0 <= o.x1 + 1 && s.x1 >= o.x0 - 1 && vOverlap(o, s) > 0.5 * Math.min(h(o), h(s))));
    if (m) Object.assign(m, union(m, s));
    else out.push({ ...s });
  }
  // Drop "rules" that are really thick blobs (filled shapes): a rule is thin.
  return out.filter((s) => (s.dir === 'h' ? h(s) <= Math.max(6, w(s) * 0.05) : w(s) <= Math.max(6, h(s) * 0.05)));
}

const clusterValues = (vs: number[], tol: number): number[] => {
  const s = vs.slice().sort((a, b) => a - b);
  const out: number[][] = [];
  for (const v of s) {
    const last = out[out.length - 1];
    if (last && v - last[last.length - 1] <= tol) last.push(v);
    else out.push([v]);
  }
  return out.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
};

/** Ruled tables: groups of ≥ 2 horizontal and ≥ 2 vertical rules that cross. */
export function findTables(segs: Segment[], tol = 6): { grid: Omit<TableGrid, 'cells'>; used: Segment[] }[] {
  const n = segs.length;
  const parent = segs.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const cross = (a: Segment, b: Segment) => {
    const [hh, vv] = a.dir === 'h' ? [a, b] : [b, a];
    return vv.x0 >= hh.x0 - tol && vv.x1 <= hh.x1 + tol && hh.y0 >= vv.y0 - tol && hh.y1 <= vv.y1 + tol;
  };
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (segs[i].dir !== segs[j].dir && cross(segs[i], segs[j])) parent[find(i)] = find(j);
  }
  const groups = new Map<number, Segment[]>();
  segs.forEach((s, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), s]); });
  const out: { grid: Omit<TableGrid, 'cells'>; used: Segment[] }[] = [];
  for (const g of groups.values()) {
    const hs = g.filter((s) => s.dir === 'h');
    const vs = g.filter((s) => s.dir === 'v');
    if (hs.length < 2 || vs.length < 2) continue;
    const ys = clusterValues(hs.map((s) => (s.y0 + s.y1) / 2), tol);
    const xs = clusterValues(vs.map((s) => (s.x0 + s.x1) / 2), tol);
    if (ys.length < 2 || xs.length < 2) continue;
    out.push({ grid: { x0: xs[0], x1: xs[xs.length - 1], y0: ys[0], y1: ys[ys.length - 1], xs, ys }, used: g });
  }
  return out;
}

/** 8-connected components of a mask: boxes (end-exclusive) + pixel counts. */
export function components(mask: ArrayLike<number>, W: number, H: number, minPixels = 1): (Box & { pixels: number })[] {
  const label = new Int32Array(W * H);
  const stack = new Int32Array(W * H);
  const out: (Box & { pixels: number })[] = [];
  let next = 1;
  for (let s = 0; s < W * H; s++) {
    if (label[s] || !mask[s]) continue;
    let sp = 0;
    stack[sp++] = s;
    label[s] = next;
    let x0 = W, y0 = H, x1 = 0, y1 = 0, n = 0;
    while (sp) {
      const p = stack[--sp];
      const x = p % W, y = (p - x) / W;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      n++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ax = x + dx, ay = y + dy;
        if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
        const q = ay * W + ax;
        if (!label[q] && mask[q]) { label[q] = next; stack[sp++] = q; }
      }
    }
    next++;
    if (n >= minPixels) out.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, pixels: n });
  }
  return out;
}

/** Dilate a mask by r (square). */
export function dilate(mask: ArrayLike<number>, W: number, H: number, r: number): Uint8Array {
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let last = -1e9;
    for (let x = 0; x < W; x++) { if (mask[y * W + x]) last = x; if (x - last <= r) tmp[y * W + x] = 1; }
    last = 1e9;
    for (let x = W - 1; x >= 0; x--) { if (mask[y * W + x]) last = x; if (last - x <= r) tmp[y * W + x] = 1; }
  }
  for (let x = 0; x < W; x++) {
    let last = -1e9;
    for (let y = 0; y < H; y++) { if (tmp[y * W + x]) last = y; if (y - last <= r) out[y * W + x] = 1; }
    last = 1e9;
    for (let y = H - 1; y >= 0; y--) { if (tmp[y * W + x]) last = y; if (last - y <= r) out[y * W + x] = 1; }
  }
  return out;
}

// ── Lines ──────────────────────────────────────────────────────────────────

/**
 * Merge boxes that sit on one row (vertical overlap ≥ 60 % of the smaller) with
 * a horizontal gap ≤ gapK × their height, left to right.
 */
export function mergeRowItems<T extends Box>(items: T[], gapK: number, merge: (a: T, b: T) => T): T[] {
  const s = items.slice().sort((a, b) => a.x0 - b.x0);
  const out: T[] = [];
  for (const it of s) {
    const m = out.findIndex((o) => {
      const ov = vOverlap(o, it) / Math.max(1, Math.min(h(o), h(it)));
      const gap = it.x0 - o.x1;
      return ov >= 0.6 && gap <= gapK * Math.min(h(o), h(it)) && gap > -0.5 * Math.min(h(o), h(it));
    });
    if (m >= 0) out[m] = merge(out[m], it);
    else out.push(it);
  }
  return out.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

/** A list marker at the start of a line: bullets and "1." / "1)" / "a)" / "(iv)". */
export function markerOf(text: string): { marker: string; rest: string } | null {
  const m = /^\s*([•·●◦▪■‣∙*–-]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\((?:[ivxlc]+)\))\s+(\S.*)$/.exec(text);
  if (!m) return null;
  // "-" / "*" / "–" only when followed by a space (they're also hyphens / footnotes).
  return { marker: /^[·●◦▪■‣∙*–-]$/.test(m[1]) ? '•' : m[1], rest: m[2] };
}

/** Join wrapped lines into one paragraph string: drop line-end hyphens, else join with a space. */
export function joinLines(lines: string[]): string {
  let out = '';
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    if (!out) { out = t; continue; }
    // "four hun-" + "dred" → "four hundred" (a lowercase continuation).
    if (/[A-Za-zÀ-ž]-$/.test(out) && /^[a-zà-ž]/.test(t)) out = out.slice(0, -1) + t;
    else out += ' ' + t;
  }
  return out;
}

// ── Reading order ───────────────────────────────────────────────────────────

/**
 * Recursive XY-cut: returns the indices of `boxes` in reading order. At each
 * node the widest whitespace gap wins (vertical gaps need ≥ minGapX, horizontal
 * ≥ minGapY); bands top→bottom, columns left→right.
 */
export function xyCut(boxes: Box[], minGapX: number, minGapY: number): number[] {
  const rec = (idx: number[]): number[] => {
    if (idx.length <= 1) return idx;
    const gaps = (axis: 'x' | 'y') => {
      const lo = axis === 'x' ? 'x0' : 'y0', hi = axis === 'x' ? 'x1' : 'y1';
      const s = idx.slice().sort((a, b) => boxes[a][lo] - boxes[b][lo]);
      const cuts: { at: number; gap: number }[] = [];
      let reach = boxes[s[0]][hi];
      for (let k = 1; k < s.length; k++) {
        const b = boxes[s[k]];
        if (b[lo] > reach) cuts.push({ at: (reach + b[lo]) / 2, gap: b[lo] - reach });
        reach = Math.max(reach, b[hi]);
      }
      return cuts;
    };
    const gx = gaps('x').filter((c) => c.gap >= minGapX);
    const gy = gaps('y').filter((c) => c.gap >= minGapY);
    const bx = gx.reduce((m, c) => (c.gap > m.gap ? c : m), { at: 0, gap: 0 });
    const by = gy.reduce((m, c) => (c.gap > m.gap ? c : m), { at: 0, gap: 0 });
    if (!bx.gap && !by.gap) {
      return idx.slice().sort((a, b) => (vOverlap(boxes[a], boxes[b]) > 0.5 * Math.min(h(boxes[a]), h(boxes[b])) ? boxes[a].x0 - boxes[b].x0 : boxes[a].y0 - boxes[b].y0));
    }
    // Compare gaps relative to their thresholds (a gutter is "wider" than a line gap).
    const useX = bx.gap / minGapX >= by.gap / minGapY;
    const cut = useX ? bx.at : by.at;
    const key = useX ? 'x0' : 'y0';
    const a = idx.filter((i) => boxes[i][key] < cut);
    const b = idx.filter((i) => boxes[i][key] >= cut);
    return [...rec(a), ...rec(b)];
  };
  return rec(boxes.map((_, i) => i));
}

// ── Blocks ──────────────────────────────────────────────────────────────────

/** Paragraph alignment from its lines inside its column. */
export function detectAlign(lines: Box[], col: Box, unit: number): Align {
  const tol = Math.max(3, unit * 0.6);
  const lefts = lines.map((l) => l.x0), rights = lines.map((l) => l.x1), mids = lines.map((l) => (l.x0 + l.x1) / 2);
  const spread = (a: number[]) => Math.max(...a) - Math.min(...a);
  const colMid = (col.x0 + col.x1) / 2;
  if (lines.length === 1) {
    const l = lines[0];
    const leftGap = l.x0 - col.x0, rightGap = col.x1 - l.x1;
    if (leftGap > 4 * unit && Math.abs(mids[0] - colMid) < 2 * tol && w(col) > w(l) * 1.3) return 'center';
    if (leftGap > 4 * unit && rightGap < tol) return 'right';
    return 'left';
  }
  const body = lines.slice(0, -1);
  if (spread(lefts) <= tol && body.every((l) => col.x1 - l.x1 <= tol * 1.5) && lines.length >= 3) return 'justify';
  if (spread(lefts) <= tol) return 'left';
  if (spread(rights) <= tol) return 'right';
  if (spread(mids) <= tol * 1.5) return 'center';
  return 'left';
}

/**
 * Group the lines of one column (reading order) into blocks. `bodySize` is the
 * page's body text size (px) for heading detection.
 */
export function blocksFromColumn(lines: LLine[], col: Box, bodySize: number, pageH: number): TextBlock[] {
  const out: TextBlock[] = [];
  let cur: LLine[] = [];
  const unit = Math.max(4, bodySize * 0.5);
  const flush = () => {
    if (!cur.length) return;
    out.push(makeBlock(cur, col, bodySize, unit, pageH));
    cur = [];
  };
  for (const l of lines) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const gap = l.y0 - prev.y1;
      const lh = Math.max(h(prev), h(l));
      const sizeJump = Math.abs(l.size - prev.size) / Math.max(1, Math.min(l.size, prev.size)) > 0.15;
      // A weight change only starts a new block when the line could start one (not a lowercase continuation).
      const styleJump = l.bold !== prev.bold && !/^\p{Ll}/u.test(l.text.trim());
      const isItem = l.bullet || !!markerOf(l.text);
      const firstIsItem = cur[0].bullet || !!markerOf(cur[0].text);
      // A list item's continuation lines are indented to its text start.
      const contIndent = firstIsItem && l.x0 > cur[0].x0 + unit;
      const indentJump = !firstIsItem && cur.length >= 1 && Math.abs(l.x0 - prev.x0) > 3 * unit && l.x0 > prev.x0 && cur.length > 1;
      const shortPrev = cur.length >= 1 && /[.!?:]$/.test(prev.text.trim()) && col.x1 - prev.x1 > w(col) * 0.25;
      if (gap > 0.85 * lh || sizeJump || styleJump || isItem || (firstIsItem && !contIndent) || indentJump || shortPrev) flush();
    }
    cur.push(l);
  }
  flush();
  return out;
}

function makeBlock(lines: LLine[], col: Box, bodySize: number, unit: number, pageH: number): TextBlock {
  const box = boxOf(lines);
  const size = median(lines.map((l) => l.size));
  const bold = lines.filter((l) => l.bold).length * 2 > lines.length;
  const italic = lines.filter((l) => l.italic).length * 2 > lines.length;
  const serif = lines.filter((l) => l.serif).length * 2 > lines.length;
  const color = lines[0].color;
  const pitches = lines.slice(1).map((l, i) => ((l.y0 + l.y1) / 2) - ((lines[i].y0 + lines[i].y1) / 2));
  const pitch = median(pitches);
  const mk = lines[0].bullet ? { marker: '•', rest: lines[0].text } : markerOf(lines[0].text);
  // Drop the marker's own word(s) from the tokens (a graphic bullet has none).
  const skip = mk && !lines[0].bullet ? Math.max(1, lines[0].words.length - mk.rest.split(/\s+/).filter(Boolean).length) : 0;
  const tokens = joinTokens(lines, skip);
  const text = tokens.map((t) => t.text).join(' ');
  let kind: TextBlock['kind'] = mk ? 'list-item' : 'paragraph';
  let level: number | undefined;
  if (!mk && lines.length <= 2 && !/^\p{Ll}/u.test(text) && (size >= bodySize * 1.25 || (bold && text.length < 80 && !/[.!?]$/.test(text)))) {
    kind = 'heading';
    level = size >= bodySize * 1.6 ? 1 : size >= bodySize * 1.25 ? 2 : 3;
  }
  // Header / footer: a short line in the top / bottom 7 % of the page.
  if (lines.length === 1 && text.length < 60 && (box.y1 < pageH * 0.07 || box.y0 > pageH * 0.93)) kind = box.y0 > pageH * 0.5 ? 'footer' : 'header';
  const align = kind === 'list-item' ? 'left' : detectAlign(lines, col, unit);
  const restLeft = lines.length > 1 ? median(lines.slice(1).map((l) => l.x0)) : lines[0].x0;
  const indent = kind === 'paragraph' && lines.length > 1 && lines[0].x0 - restLeft > unit ? lines[0].x0 - restLeft : 0;
  // A list item's text starts where its continuation lines start, else after the marker.
  let textX: number | undefined;
  if (mk) {
    if (lines.length > 1) textX = restLeft;
    else if (lines[0].bullet) textX = lines[0].x0;
    else {
      const first = lines[0].words[0];
      const second = lines[0].words[1];
      textX = second ? second.x0 : first ? first.x1 + unit : lines[0].x0 + 2 * unit;
    }
  }
  return { kind, lines, box, col, align, level, marker: mk?.marker, textX, indent, text, tokens, size, bold, italic, serif, color, pitch };
}

/** Greedy line breaking: words → lines whose measured width ≤ maxWidth (a too-long word gets its own line). */
export function wrapWords(words: string[], measure: (s: string) => number, maxWidth: number, firstIndent = 0): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let limit = maxWidth - firstIndent;
  for (const word of words) {
    const next = cur.length ? `${cur.join(' ')} ${word}` : word;
    if (cur.length && measure(next) > limit) {
      out.push(cur);
      cur = [word];
      limit = maxWidth;
    } else cur.push(word);
  }
  if (cur.length) out.push(cur);
  return out;
}

// ── Pages ──────────────────────────────────────────────────────────────────

/** A printed page number ("3", "- 3 -", "Page 3", "Page 3 of 9", "3 / 9") in the top / bottom 10 %. */
export function pageNumberOf(lines: (Box & { text: string })[], pageH: number): number | null {
  const cands = lines.filter((l) => l.y0 > pageH * 0.88 || l.y1 < pageH * 0.12);
  for (const l of cands) {
    const m = /^\s*(?:page|p\.|seite|página|pagina)?\s*[-–]?\s*(\d{1,4})\s*[-–]?\s*(?:(?:of|\/|von|de|di)\s*\d{1,4})?\s*$/i.exec(l.text);
    if (m) return Number(m[1]);
  }
  return null;
}

/** Order pages by their printed numbers when EVERY page has one and they're distinct; else keep the given order. */
export function orderByPageNumbers(nums: (number | null)[]): number[] {
  const idx = nums.map((_, i) => i);
  if (nums.length < 2 || nums.some((n) => n === null) || new Set(nums).size !== nums.length) return idx;
  return idx.sort((a, b) => (nums[a] as number) - (nums[b] as number));
}

/**
 * A two-page spread: a landscape image whose text never crosses a central
 * vertical band and that has text on both halves → the gutter x, else null.
 */
export function spreadSplit(lines: Box[], W: number, H: number): number | null {
  if (W < H * 1.2 || lines.length < 4) return null;
  for (const f of [0.5, 0.48, 0.52, 0.46, 0.54]) {
    const x = W * f;
    const band = W * 0.02;
    if (lines.some((l) => l.x0 < x + band && l.x1 > x - band)) continue;
    const left = lines.filter((l) => l.x1 <= x).length;
    const right = lines.filter((l) => l.x0 >= x).length;
    if (left >= 2 && right >= 2) return Math.round(x);
  }
  return null;
}

/** Output page size (points) for a normalised page aspect (w / h): A4 / Letter when close, else A4 width. */
export function outputPageSize(aspect: number): { width: number; height: number; name: string } {
  const A4 = { width: 595.28, height: 841.89 }, LETTER = { width: 612, height: 792 };
  const near = (a: number, b: number) => Math.abs(a - b) / b < 0.035;
  if (near(aspect, A4.width / A4.height)) return { ...A4, name: 'A4' };
  if (near(aspect, LETTER.width / LETTER.height)) return { ...LETTER, name: 'Letter' };
  if (near(aspect, A4.height / A4.width)) return { width: A4.height, height: A4.width, name: 'A4 landscape' };
  if (near(aspect, LETTER.height / LETTER.width)) return { width: 792, height: 612, name: 'Letter landscape' };
  return aspect >= 1 ? { width: 841.89, height: 841.89 / aspect, name: 'Custom' } : { width: 595.28, height: 595.28 / aspect, name: 'Custom' };
}

// ── Helpers shared with the browser side ────────────────────────────────────

/** Rotate an RGBA image clockwise by a multiple of 90° (lossless). */
export function rotate90(src: Uint8ClampedArray, W: number, H: number, rot: 0 | 90 | 180 | 270): { data: Uint8ClampedArray; width: number; height: number } {
  if (rot === 0) return { data: src, width: W, height: H };
  const sideways = rot !== 180;
  const w2 = sideways ? H : W, h2 = sideways ? W : H;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let nx: number, ny: number;
    if (rot === 90) { nx = H - 1 - y; ny = x; } else if (rot === 180) { nx = W - 1 - x; ny = H - 1 - y; } else { nx = y; ny = W - 1 - x; }
    const s = (y * W + x) * 4, d = (ny * w2 + nx) * 4;
    out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2]; out[d + 3] = src[s + 3];
  }
  return { data: out, width: w2, height: h2 };
}

export interface Token { text: string; score: number }

/**
 * The words of consecutive lines as paragraph tokens (the same joining rule as
 * `joinLines`: a line-end hyphen + a lowercase continuation merges two tokens),
 * each with the LOWEST recognition score of the words it came from.
 * `skipFirst` drops leading words of the first line (a list marker).
 */
export function joinTokens(lines: { words: { text: string; score: number }[] }[], skipFirst = 0): Token[] {
  const out: Token[] = [];
  lines.forEach((l, li) => {
    const words = li === 0 ? l.words.slice(skipFirst) : l.words;
    words.forEach((wd, wi) => {
      const last = out[out.length - 1];
      if (wi === 0 && last && /[A-Za-zÀ-ž]-$/.test(last.text) && /^[a-zà-ž]/.test(wd.text)) {
        last.text = last.text.slice(0, -1) + wd.text;
        last.score = Math.min(last.score, wd.score);
      } else out.push({ text: wd.text, score: wd.score });
    });
  });
  return out;
}

/** Ink mask of a gray image: darker than the local paper (a big blur of the ink-clipped image) by `thresh`. */
export function inkMaskFromGray(gray: Float32Array, W: number, H: number, blur: (g: Float32Array, w: number, h: number, r: number) => Float32Array, thresh = 45): Uint8Array {
  const r = Math.max(8, Math.round(Math.max(W, H) / 40));
  const sample: number[] = [];
  for (let i = 0; i < gray.length; i += 7) sample.push(gray[i]);
  sample.sort((a, b) => a - b);
  const paper = sample[Math.floor(sample.length * 0.9)] ?? 255;
  // Clip dark ink up first so text doesn't darken its own paper estimate.
  const clipped = new Float32Array(gray.length);
  for (let i = 0; i < gray.length; i++) clipped[i] = Math.max(gray[i], paper - 30);
  const bg = blur(blur(clipped, W, H, r), W, H, r);
  const out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++) out[i] = bg[i] - gray[i] > thresh ? 1 : 0;
  return out;
}
