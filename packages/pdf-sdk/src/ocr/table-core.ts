// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Tables WITHOUT ruling lines (and half-ruled ones) — detection + export.
 * Pure (no DOM / PDF), unit-tested in Node (tools/render-parity/verify-table-detect.test.ts).
 * Works on word/run boxes in any y-down unit (scan pixels or PDF points), so the
 * same code serves scanned pages (OCR words) and digital PDFs (text runs).
 *
 *  1. Rows: items on one baseline (vertical overlap) form a row; each row is
 *     split into CELLS at gaps wider than ~1.1 × the line height (a word space
 *     is ~0.3 × — table gutters are much wider).
 *  2. Candidates: runs of ≥ 3 consecutive multi-cell rows (vertically close).
 *     Prose in two text columns also gives 2 "cells" per row, so a run whose
 *     cells are mostly long (≥ 5 words) is rejected.
 *  3. Columns: the union of the cells' x-extents over the run → column bands;
 *     the whitespace channels between bands are the invisible vertical rules.
 *  4. Multi-line cells: a row that fills fewer columns than usual and sits
 *     closer to the previous row than the usual row gap is that row's
 *     continuation (its words join the cells above).
 *  5. Header: the first row when it's bold, has a rule under it, or is all
 *     text over numeric columns. Alignment: a column whose body cells are
 *     mostly numbers is right-aligned.
 *  6. Horizontal rules inside / around the table (header-only or row lines)
 *     are absorbed as the table's partial ruling.
 *  7. Vertical rules that run down the table (a ruled grid, e.g. an invoice)
 *     WIN over whitespace: the columns are exactly the spaces between them and
 *     every text item goes to the column holding its centre — so a narrow
 *     column next to a wide one ("Item | Description") is never merged just
 *     because the gap between their texts is small.
 * Export: RFC 4180 CSV and GitHub-flavoured Markdown, with escaping.
 */

export interface TItem { text: string; x0: number; y0: number; x1: number; y1: number; bold?: boolean; score?: number }
export interface TRule { x0: number; x1: number; y: number }
/** A vertical rule (column line) on the page. */
export interface TVRule { x: number; y0: number; y1: number }
export type ColAlign = 'left' | 'right';

export interface DetectedTable {
  x0: number; y0: number; x1: number; y1: number;
  /** Column boundaries (ascending, length = columns + 1). */
  xs: number[];
  /** Row boundaries (ascending, length = rows + 1). */
  ys: number[];
  /** cells[row][col] = the items in that cell, reading order. */
  cells: TItem[][][];
  header: boolean;
  align: ColAlign[];
  /** 'partial' when horizontal rules were found with it (header rule / row lines). */
  ruled: 'none' | 'partial';
  /** Indices (into the input rows) the table consumed. */
  rowIndices: number[];
}

const NUM = /^[-+(]?[$€£¥]?\s?\d[\d.,\s]*%?\)?\s?[$€£¥%]?$|^[-–—]$/;
/** A cell that reads as a number / amount / percentage. */
export const isNumeric = (s: string) => NUM.test(s.trim());

const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = a.slice().sort((p, q) => p - q);
  return s[s.length >> 1];
};

export interface TRow { items: TItem[]; y0: number; y1: number }

/** Group items into rows (vertical overlap ≥ 50 % of the smaller), top → bottom, items left → right. */
export function groupRows(items: TItem[]): TRow[] {
  const rows: TRow[] = [];
  for (const it of items.slice().sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2)) {
    const r = rows.find((row) => Math.min(row.y1, it.y1) - Math.max(row.y0, it.y0) >= 0.5 * Math.min(row.y1 - row.y0, it.y1 - it.y0));
    if (r) { r.items.push(it); r.y0 = Math.min(r.y0, it.y0); r.y1 = Math.max(r.y1, it.y1); } else rows.push({ items: [it], y0: it.y0, y1: it.y1 });
  }
  for (const r of rows) r.items.sort((a, b) => a.x0 - b.x0);
  return rows.sort((a, b) => a.y0 - b.y0);
}

/** Split a row's items into cells at gaps wider than `gap`. */
export function rowCells(row: TRow, gap: number): TItem[][] {
  const out: TItem[][] = [];
  for (const it of row.items) {
    const last = out[out.length - 1];
    if (last && it.x0 - last[last.length - 1].x1 <= gap) last.push(it);
    else out.push([it]);
  }
  return out;
}

const span = (c: TItem[]) => ({ x0: c[0].x0, x1: c[c.length - 1].x1 });
const words = (c: TItem[]) => c.reduce((n, it) => n + it.text.split(/\s+/).filter(Boolean).length, 0);

/**
 * Detect tables among text `rows` (from `groupRows`). `unit` = the body line
 * height; `rules` = horizontal rules on the page (optional).
 */
export function detectTables(rows: TRow[], unit: number, rules: TRule[] = [], vrules: TVRule[] = []): DetectedTable[] {
  const gap = unit * 1.1;
  const cellsOf = rows.map((r) => rowCells(r, gap));
  const out: DetectedTable[] = [];
  let i = 0;
  while (i < rows.length) {
    if (cellsOf[i].length < 2) { i++; continue; }
    // Grow a run of rows; single-cell rows may continue a cell (checked later).
    const run = [i];
    let j = i + 1;
    while (j < rows.length && rows[j].y0 - rows[j - 1].y1 < unit * 2.2) {
      if (cellsOf[j].length < 2) {
        // A lone cell is only allowed as a wrapped continuation (close + followed by more table, or last).
        if (rows[j].y0 - rows[j - 1].y1 > unit * 0.9) break;
      }
      run.push(j);
      j++;
    }
    while (run.length && cellsOf[run[run.length - 1]].length < 2 && run.length > 1) run.pop();
    const multi = run.filter((k) => cellsOf[k].length >= 2);
    const allCells = multi.flatMap((k) => cellsOf[k]);
    const prose = allCells.filter((c) => words(c) >= 5).length >= allCells.length * 0.5;
    if (multi.length < 3 || prose) { i++; continue; }
    // Column bands = union of multi-cell rows' cell extents (rows with one wide cell excluded).
    const ivs = multi.flatMap((k) => cellsOf[k].map(span)).sort((a, b) => a.x0 - b.x0);
    const bands: { x0: number; x1: number }[] = [];
    for (const v of ivs) {
      const last = bands[bands.length - 1];
      if (last && v.x0 <= last.x1 + unit * 0.3) last.x1 = Math.max(last.x1, v.x1);
      else bands.push({ ...v });
    }
    if (bands.length < 2) { i = j; continue; }
    // Two text columns of prose also line up in bands; a real table has at
    // least one column of short entries (numbers, names, codes).
    const colLen = bands.map((b) => median(multi.flatMap((k) => cellsOf[k].filter((c) => { const s = span(c); return s.x0 < b.x1 && s.x1 > b.x0; }).map((c) => c.map((t) => t.text).join(' ').length))));
    if (colLen.every((n) => n >= 15)) { i = j; continue; }
    let xs = [bands[0].x0];
    for (let b = 1; b < bands.length; b++) xs.push((bands[b - 1].x1 + bands[b].x0) / 2);
    xs.push(bands[bands.length - 1].x1);
    // Ruled grid: vertical rules covering most of the table's height define the columns.
    const ruledXs = ruledColumns(vrules, rows, run, xs[0], xs[xs.length - 1], unit);
    if (ruledXs) {
      xs = ruledXs;
      bands.length = 0;
      for (let b = 0; b + 1 < xs.length; b++) bands.push({ x0: xs[b], x1: xs[b + 1] });
    }
    const colAt = (mid: number) => {
      let k = xs.findIndex((x, n) => n + 1 < xs.length && mid >= x && mid < xs[n + 1]);
      if (k < 0) k = mid < xs[0] ? 0 : bands.length - 1;
      return k;
    };
    const colOf = (c: TItem[]) => {
      const s = span(c);
      return colAt((s.x0 + s.x1) / 2);
    };
    // Rows + multi-line cells.
    const rowGaps = multi.slice(1).map((k, n) => rows[k].y0 - rows[multi[n]].y1);
    const usualGap = median(rowGaps);
    const filledCount = median(multi.map((k) => cellsOf[k].length));
    const tRows: { idx: number[]; cells: TItem[][] }[] = [];
    for (const k of run) {
      const cells: TItem[][] = bands.map(() => []);
      if (ruledXs) for (const it of rows[k].items.flatMap((x) => splitAtRules(x, ruledXs.slice(1, -1)))) cells[colAt((it.x0 + it.x1) / 2)].push(it);
      else for (const c of cellsOf[k]) cells[colOf(c)].push(...c);
      const filled = cells.filter((c) => c.length).length;
      const prev = tRows[tRows.length - 1];
      const g = prev ? rows[k].y0 - rows[prev.idx[prev.idx.length - 1]].y1 : Infinity;
      const continuation = prev && filled < filledCount && (g < usualGap * 0.75 || g < unit * 0.45)
        // its cells mustn't collide with numbers already in the row above
        && cells.every((c, n) => !c.length || !prev.cells[n].length || !isNumeric(prev.cells[n].map((t) => t.text).join(' ')));
      if (continuation) {
        cells.forEach((c, n) => prev.cells[n].push(...c));
        prev.idx.push(k);
      } else tRows.push({ idx: [k], cells });
    }
    if (tRows.length < 3) { i = j; continue; }
    const text = (c: TItem[]) => c.map((t) => t.text).join(' ');
    // Alignment: a column of mostly numbers (body rows) is right-aligned.
    const body = tRows.slice(1);
    const align: ColAlign[] = bands.map((_, c) => {
      const vals = body.map((r) => text(r.cells[c])).filter(Boolean);
      return vals.length && vals.filter(isNumeric).length >= vals.length * 0.6 ? 'right' : 'left';
    });
    const y0 = rows[run[0]].y0, y1 = rows[run[run.length - 1]].y1;
    const x0 = xs[0], x1 = xs[xs.length - 1];
    const near = rules.filter((r) => r.y > y0 - unit * 1.2 && r.y < y1 + unit * 1.2 && Math.min(r.x1, x1) - Math.max(r.x0, x0) > (x1 - x0) * 0.5);
    const first = tRows[0];
    const firstText = first.cells.map(text);
    const headerRule = near.some((r) => r.y > rows[first.idx[first.idx.length - 1]].y1 - unit * 0.2 && r.y < rows[tRows[1].idx[0]].y0 + unit * 0.2);
    const header = first.cells.flat().length > 0 && (
      first.cells.flat().every((t) => t.bold) || headerRule ||
      (align.includes('right') && firstText.every((s) => !s || !isNumeric(s)))
    );
    const ys = [y0];
    for (let n = 1; n < tRows.length; n++) {
      const a = rows[tRows[n - 1].idx[tRows[n - 1].idx.length - 1]].y1, b = rows[tRows[n].idx[0]].y0;
      ys.push((a + b) / 2);
    }
    ys.push(y1);
    const pad = unit * 0.35;
    xs[0] -= pad; xs[xs.length - 1] += pad;
    ys[0] -= pad * 0.6; ys[ys.length - 1] += pad * 0.6;
    out.push({
      x0: xs[0], x1: xs[xs.length - 1], y0: ys[0], y1: ys[ys.length - 1],
      xs, ys, cells: tRows.map((r) => r.cells), header, align, ruled: near.length || ruledXs ? 'partial' : 'none',
      rowIndices: run,
    });
    i = j;
  }
  return out;
}

/**
 * A text run that crosses a column line (PDF text extraction joins "SKU-4400"
 * and "Widget model A" into one run when the gap is small) is split at the
 * word break nearest the line. Positions inside the run are estimated from the
 * character index (proportional) — only word breaks are cut, never words.
 */
export function splitAtRules(it: TItem, lines: number[]): TItem[] {
  const w = it.x1 - it.x0;
  const cut = lines.find((x) => x > it.x0 + w * 0.02 && x < it.x1 - w * 0.02);
  if (cut == null || it.text.length < 3) return [it];
  const target = ((cut - it.x0) / w) * it.text.length;
  let best = -1;
  for (let i = 1; i < it.text.length - 1; i++) {
    if (/\s/.test(it.text[i]!) && (best < 0 || Math.abs(i - target) < Math.abs(best - target))) best = i;
  }
  if (best < 0) return [it];
  const left = it.text.slice(0, best).trimEnd(), right = it.text.slice(best + 1).trimStart();
  if (!left || !right) return [it];
  const a: TItem = { ...it, text: left, x1: Math.min(cut, it.x0 + (w * best) / it.text.length) };
  const b: TItem = { ...it, text: right, x0: Math.max(cut, it.x0 + (w * (best + 1)) / it.text.length) };
  return [...splitAtRules(a, lines), ...splitAtRules(b, lines)];
}

/**
 * Column boundaries from vertical rules that run down the table (≥ 60 % of its
 * height), or null when there's no interior rule. Columns that hold no text in
 * any row are merged away (a double rule, a decorative margin line).
 */
export function ruledColumns(vrules: TVRule[], rows: TRow[], run: number[], x0: number, x1: number, unit: number): number[] | null {
  if (!vrules.length || !run.length) return null;
  const ty0 = rows[run[0]].y0, ty1 = rows[run[run.length - 1]].y1;
  const xsAll = vrules
    .filter((r) => r.x > x0 - unit * 1.5 && r.x < x1 + unit * 1.5 && Math.min(r.y1, ty1) - Math.max(r.y0, ty0) >= (ty1 - ty0) * 0.6)
    .map((r) => r.x)
    .sort((a, b) => a - b);
  const lines: number[] = [];
  for (const x of xsAll) if (!lines.length || x - lines[lines.length - 1] > unit * 0.5) lines.push(x);
  const interior = lines.filter((x) => x > x0 + unit * 0.5 && x < x1 - unit * 0.5);
  if (!interior.length) return null;
  const left = lines[0] <= x0 + unit * 0.5 ? Math.min(lines[0], x0) : x0;
  const right = lines[lines.length - 1] >= x1 - unit * 0.5 ? Math.max(lines[lines.length - 1], x1) : x1;
  const xs = [left, ...interior, right];
  // Merge away columns no item's centre falls into.
  const items = run.flatMap((k) => rows[k].items);
  const used = (a: number, b: number) => items.some((it) => { const m = (it.x0 + it.x1) / 2; return m >= a && m < b; });
  for (let n = 1; n < xs.length - 1;) {
    if (!used(xs[n - 1], xs[n]) || !used(xs[n], xs[n + 1])) xs.splice(n, 1);
    else n++;
  }
  return xs.length >= 3 ? xs : null;
}

/** Plain text grid of a table (cell items joined by spaces). */
export const tableRows = (t: Pick<DetectedTable, 'cells'>): string[][] => t.cells.map((r) => r.map((c) => c.map((it) => it.text).join(' ').replace(/\s+/g, ' ').trim()));

/** RFC 4180 CSV (CRLF rows; fields quoted when they hold a comma, quote, line break or edge space). */
export function toCsv(rows: string[][]): string {
  const esc = (s: string) => (/[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

/** GitHub-flavoured Markdown table. Without a header row, an empty header is emitted (GFM needs one). */
export function toMarkdown(rows: string[][], opts: { header?: boolean; align?: ColAlign[] } = {}): string {
  if (!rows.length) return '';
  const cols = Math.max(...rows.map((r) => r.length));
  const esc = (s: string) => (s ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  const line = (r: string[]) => `| ${Array.from({ length: cols }, (_, i) => esc(r[i] ?? '')).join(' | ')} |`;
  const sep = `| ${Array.from({ length: cols }, (_, i) => (opts.align?.[i] === 'right' ? '---:' : '---')).join(' | ')} |`;
  const head = opts.header ? rows[0] : Array.from({ length: cols }, () => '');
  const body = opts.header ? rows.slice(1) : rows;
  return [line(head), sep, ...body.map(line)].join('\n') + '\n';
}

/** Escape Markdown inline syntax in running text. */
export const mdText = (s: string) => s.replace(/([\\`*_[\]#<>|])/g, '\\$1');
