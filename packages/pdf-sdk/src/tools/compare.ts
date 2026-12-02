// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Compare two PDFs — the pure, dependency-free half (unit-tested in Node):
 *
 *  - `compareTexts`: a word-level diff of the two documents' text (Myers O(ND),
 *    common prefix/suffix trimmed). The diff runs over the WHOLE document so an
 *    inserted page or reflowed paragraph doesn't make every later page "changed";
 *    if the documents are too different for that to be cheap it falls back to a
 *    page-by-page diff. Each change knows its page in both versions.
 *  - `pixelDiff`: a visual overlay of two rendered pages — unchanged content
 *    greyed out, content only in the NEW version green, only in the ORIGINAL
 *    red — plus the changed regions as page-fraction boxes.
 *
 * Text extraction + rendering (PDFium) live in `compare-pdf.ts`.
 */

/* ── Myers diff ─────────────────────────────────────────────────────────────── */

export type DiffOp = 'equal' | 'insert' | 'delete';
/** A run of one op: `a` = [start, end) in the original, `b` = [start, end) in the new. */
export interface DiffRun { op: DiffOp; a: [number, number]; b: [number, number] }

/**
 * Shortest edit script between two sequences (compared with `===`). Returns
 * `null` when more than `maxD` edits are needed (bounds time + memory: the trace
 * costs ~maxD² ints).
 */
export function diffSequences<T>(a: readonly T[], b: readonly T[], maxD = 2500): DiffRun[] | null {
  // Trim the common prefix / suffix — most real comparisons are tiny edits.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const core = myers(A, B, maxD);
  if (!core) return null;
  const runs: DiffRun[] = [];
  const push = (op: DiffOp, a0: number, a1: number, b0: number, b1: number) => {
    if (a1 === a0 && b1 === b0) return;
    const last = runs[runs.length - 1];
    if (last && last.op === op && last.a[1] === a0 && last.b[1] === b0) { last.a[1] = a1; last.b[1] = b1; return; }
    runs.push({ op, a: [a0, a1], b: [b0, b1] });
  };
  push('equal', 0, pre, 0, pre);
  for (const r of core) push(r.op, r.a[0] + pre, r.a[1] + pre, r.b[0] + pre, r.b[1] + pre);
  push('equal', a.length - suf, a.length, b.length - suf, b.length);
  return runs;
}

function myers<T>(a: readonly T[], b: readonly T[], maxD: number): DiffRun[] | null {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return [{ op: 'insert', a: [0, 0], b: [0, m] }];
  if (m === 0) return [{ op: 'delete', a: [0, n], b: [0, 0] }];
  const max = n + m;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= Math.min(max, maxD); d++) {
    trace.push(v.slice(off - d, off + d + 1)); // V as it was BEFORE step d (k ∈ [-d, d])
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, n, m, d);
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], n: number, m: number, dEnd: number): DiffRun[] {
  const out: DiffRun[] = [];
  let x = n;
  let y = m;
  const at = (d: number, k: number) => trace[d][k + d]; // trace[d] covers k ∈ [-d, d]
  for (let d = dEnd; d > 0; d--) {
    const k = x - y;
    // trace[d] holds V before step d, i.e. after step d-1 (k ∈ [-(d-1), d-1] valid).
    const prevDown = k === -d || (k !== d && at(d, k - 1) < at(d, k + 1));
    const prevK = prevDown ? k + 1 : k - 1;
    const prevX = at(d, prevK);
    const prevY = prevX - prevK;
    const midX = prevDown ? prevX : prevX + 1;
    const midY = midX - k;
    if (x > midX) out.push({ op: 'equal', a: [midX, x], b: [midY, y] });
    if (prevDown) out.push({ op: 'insert', a: [prevX, prevX], b: [prevY, prevY + 1] });
    else out.push({ op: 'delete', a: [prevX, prevX + 1], b: [prevY, prevY] });
    x = prevX;
    y = prevY;
  }
  if (x > 0) out.push({ op: 'equal', a: [0, x], b: [0, y] });
  return out.reverse();
}

/* ── Text comparison ────────────────────────────────────────────────────────── */

export interface Token { text: string; page: number }

/** Split page texts into word tokens. NFKC folds ligatures (ﬁ → fi) and
 *  full-width forms so the same words extracted differently still match. */
export function tokenize(pages: readonly string[]): Token[] {
  const out: Token[] = [];
  pages.forEach((t, page) => {
    for (const w of t.normalize('NFKC').split(/\s+/)) if (w) out.push({ text: w, page });
  });
  return out;
}

export interface TextChange {
  /** Stable index in document order. */
  id: number;
  kind: 'added' | 'removed' | 'changed';
  /** Text only in the original (empty for pure additions). */
  removed: string;
  /** Text only in the new version (empty for pure removals). */
  added: string;
  /** 0-based page in the original / new version where the change sits. */
  pageA: number;
  pageB: number;
  /** A few unchanged words around the change, for the list. */
  before: string;
  after: string;
}

/** One inline piece of a page's diff view. */
export interface DiffSegment { op: DiffOp; text: string; change?: number }

export interface TextComparison {
  changes: TextChange[];
  /** Per page of the NEW version (removed text anchored where it used to be). */
  pages: DiffSegment[][];
  /** Original pages with no counterpart (removed text past the new version's end is anchored to its last page). */
  pageCountA: number;
  pageCountB: number;
  /** True when the documents were too different for a whole-document diff and
   *  each page was compared with the page of the same number instead. */
  pageByPage: boolean;
  wordsA: number;
  wordsB: number;
}

const CONTEXT = 6;

/**
 * Word-level comparison of two documents' page texts. `pagesA` = the original,
 * `pagesB` = the new version.
 */
export function compareTexts(pagesA: readonly string[], pagesB: readonly string[], opts: { maxEdits?: number } = {}): TextComparison {
  const ta = tokenize(pagesA);
  const tb = tokenize(pagesB);
  // Intern words → ints (fast === compare, less memory than strings).
  const ids = new Map<string, number>();
  const intern = (t: Token) => { let i = ids.get(t.text); if (i === undefined) { i = ids.size; ids.set(t.text, i); } return i; };
  const ia = ta.map(intern);
  const ib = tb.map(intern);

  let runs = diffSequences(ia, ib, opts.maxEdits ?? 2500);
  let pageByPage = false;
  if (!runs) {
    pageByPage = true;
    runs = pageByPageRuns(ta, tb, ia, ib, opts.maxEdits ?? 2500);
  }

  const pageCountB = Math.max(pagesB.length, 1);
  const pages: DiffSegment[][] = Array.from({ length: pageCountB }, () => []);
  const changes: TextChange[] = [];
  const words = (toks: Token[], s: number, e: number) => toks.slice(s, e).map((t) => t.text).join(' ');
  // Page (in B) where removed text at B-position `bpos` shows up.
  const anchorB = (bpos: number, aPage: number) =>
    tb[bpos]?.page ?? tb[bpos - 1]?.page ?? Math.min(aPage, pageCountB - 1);

  const addSeg = (page: number, seg: DiffSegment) => {
    const list = pages[page];
    const last = list[list.length - 1];
    if (last && last.op === seg.op && last.change === seg.change) last.text += ' ' + seg.text;
    else list.push(seg);
  };

  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.op === 'equal') {
      // Split by page of B (an equal run can span pages).
      for (let j = r.b[0]; j < r.b[1]; j++) addSeg(tb[j].page, { op: 'equal', text: tb[j].text });
      continue;
    }
    // Merge an adjacent delete+insert pair into one "changed" entry.
    let del: DiffRun | null = r.op === 'delete' ? r : null;
    let ins: DiffRun | null = r.op === 'insert' ? r : null;
    const next = runs[i + 1];
    if (next && next.op !== 'equal' && next.op !== r.op) {
      if (next.op === 'delete') del = next; else ins = next;
      i++;
    }
    const id = changes.length;
    const aStart = del ? del.a[0] : r.a[0];
    const bStart = ins ? ins.b[0] : r.b[0];
    const bEnd = ins ? ins.b[1] : bStart;
    const aEnd = del ? del.a[1] : aStart;
    const pageA = ta[aStart]?.page ?? ta[aStart - 1]?.page ?? 0;
    const pageB = ins ? tb[bStart].page : anchorB(bStart, pageA);
    changes.push({
      id,
      kind: del && ins ? 'changed' : ins ? 'added' : 'removed',
      removed: del ? words(ta, del.a[0], del.a[1]) : '',
      added: ins ? words(tb, ins.b[0], ins.b[1]) : '',
      pageA,
      pageB,
      before: words(tb, Math.max(0, bStart - CONTEXT), bStart) || words(ta, Math.max(0, aStart - CONTEXT), aStart),
      after: words(tb, bEnd, bEnd + CONTEXT) || words(ta, aEnd, aEnd + CONTEXT),
    });
    if (del) {
      // Removed words: anchored to the page in B where they'd have been. If the
      // removal spans original pages, keep it on one anchor page (simple + readable).
      addSeg(pageB, { op: 'delete', text: words(ta, del.a[0], del.a[1]), change: id });
    }
    if (ins) for (let j = ins.b[0]; j < ins.b[1]; j++) addSeg(tb[j].page, { op: 'insert', text: tb[j].text, change: id });
  }

  return { changes, pages, pageCountA: pagesA.length, pageCountB: pagesB.length, pageByPage, wordsA: ta.length, wordsB: tb.length };
}

/** Fallback: page i of A vs page i of B, each with its own edit budget; a page
 *  that's too different becomes "all removed + all added". */
function pageByPageRuns(ta: Token[], tb: Token[], ia: number[], ib: number[], maxD: number): DiffRun[] {
  const ranges = (toks: Token[]) => {
    const r = new Map<number, [number, number]>();
    toks.forEach((t, i) => { const x = r.get(t.page); if (x) x[1] = i + 1; else r.set(t.page, [i, i + 1]); });
    return r;
  };
  const ra = ranges(ta);
  const rb = ranges(tb);
  const maxPage = Math.max(-1, ...ra.keys(), ...rb.keys());
  const out: DiffRun[] = [];
  let ca = 0;
  let cb = 0;
  for (let p = 0; p <= maxPage; p++) {
    const [a0, a1] = ra.get(p) ?? [ca, ca];
    const [b0, b1] = rb.get(p) ?? [cb, cb];
    const sub = diffSequences(ia.slice(a0, a1), ib.slice(b0, b1), Math.min(maxD, 1500)) ?? [
      { op: 'delete' as const, a: [0, a1 - a0] as [number, number], b: [0, 0] as [number, number] },
      { op: 'insert' as const, a: [a1 - a0, a1 - a0] as [number, number], b: [0, b1 - b0] as [number, number] },
    ];
    for (const s of sub) {
      if (s.a[0] === s.a[1] && s.b[0] === s.b[1]) continue;
      out.push({ op: s.op, a: [s.a[0] + a0, s.a[1] + a0], b: [s.b[0] + b0, s.b[1] + b0] });
    }
    ca = a1;
    cb = b1;
  }
  return out;
}

/* ── Visual overlay ─────────────────────────────────────────────────────────── */

export interface Raster { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> }

/** A changed region as fractions of the composite (top-left origin). */
export interface Region { x: number; y: number; w: number; h: number }

export interface PixelComparison extends Raster {
  /** Changed pixels / all pixels with ink in either version (0 when both blank). */
  ratio: number;
  changedPixels: number;
  regions: Region[];
}

const ADDED: [number, number, number] = [22, 163, 74]; // green-600
const REMOVED: [number, number, number] = [220, 38, 38]; // red-600

/**
 * Pixel-diff two renders (RGBA, same width; heights may differ — the missing
 * area is white). A pixel is "changed" when the luminance differs by more than
 * `threshold` (0–255; default ignores anti-aliasing noise). Unchanged ink is
 * drawn light grey so the colours stand out.
 */
export function pixelDiff(a: Raster, b: Raster, opts: { threshold?: number; cell?: number } = {}): PixelComparison {
  const threshold = opts.threshold ?? 64;
  const cell = opts.cell ?? 12;
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const out = new Uint8ClampedArray(width * height * 4);
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const grid = new Uint8Array(cols * rows);
  const lum = (r: Raster, x: number, y: number) => {
    if (x >= r.width || y >= r.height) return 255;
    const i = (y * r.width + x) * 4;
    const al = r.data[i + 3] / 255;
    // Composite on white so transparent pixels read as paper.
    return 255 - al * (255 - (0.299 * r.data[i] + 0.587 * r.data[i + 1] + 0.114 * r.data[i + 2]));
  };
  let changed = 0;
  let ink = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const la = lum(a, x, y);
      const lb = lum(b, x, y);
      const o = (y * width + x) * 4;
      if (la < 235 || lb < 235) ink++;
      if (Math.abs(la - lb) > threshold) {
        changed++;
        grid[Math.floor(y / cell) * cols + Math.floor(x / cell)] = 1;
        const c = lb < la ? ADDED : REMOVED; // darker in the new version → added
        out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = 255;
      } else {
        const g = 255 - (255 - Math.min(la, lb)) * 0.3; // faded unchanged ink
        out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
      }
    }
  }
  return { width, height, data: out, changedPixels: changed, ratio: ink ? changed / ink : 0, regions: gridRegions(grid, cols, rows, cell, width, height) };
}

/** Connected changed cells (8-neighbour, 1-cell gaps bridged) → bounding boxes. */
function gridRegions(grid: Uint8Array, cols: number, rows: number, cell: number, width: number, height: number): Region[] {
  const seen = new Uint8Array(grid.length);
  const out: Region[] = [];
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i] || seen[i]) continue;
    let minC = cols, minR = rows, maxC = -1, maxR = -1;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      const c = j % cols;
      const r = (j - c) / cols;
      if (c < minC) minC = c; if (c > maxC) maxC = c;
      if (r < minR) minR = r; if (r > maxR) maxR = r;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
          const k = rr * cols + cc;
          if (grid[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
        }
      }
    }
    const x0 = minC * cell;
    const y0 = minR * cell;
    const x1 = Math.min(width, (maxC + 1) * cell);
    const y1 = Math.min(height, (maxR + 1) * cell);
    out.push({ x: x0 / width, y: y0 / height, w: (x1 - x0) / width, h: (y1 - y0) / height });
  }
  return out.sort((p, q) => p.y - q.y || p.x - q.x);
}
