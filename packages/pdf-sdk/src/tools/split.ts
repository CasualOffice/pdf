// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Split PDF engine — pure bytes-in / bytes-out, no EmbedPDF dependency.
 *
 *  - `parseRanges` turns "1-3, 5, 8-" into page ranges with plain-language errors.
 *  - `planSplit` turns a mode (ranges / every N / extract / each page) into a list
 *    of output files (name + 0-based page indices) — cheap, so the UI previews it live.
 *  - `splitPdf` builds those files with `assemblePdf` (preserve.ts): pages are copied
 *    with inherited /Rotate, /MediaBox, /CropBox, AND the document-level structure
 *    that belongs to the kept pages comes along — the form keeps working, bookmarks
 *    and named destinations are remapped, tags/labels/attachments/layers/metadata
 *    are kept (anything that can't be kept is reported in `notes`). It loads the
 *    source ONCE, yields to the UI between files, reports progress and honours an
 *    AbortSignal.
 *  - `zipFiles` packs several outputs into one ZIP (fflate, MIT; stored — PDF
 *    streams are already compressed, so deflating again costs time for ~no gain).
 */

/** Inclusive, 1-based page range. */
export interface PageRange {
  from: number;
  to: number;
}

export type ParseRangesResult =
  | { ok: true; ranges: PageRange[] }
  | { ok: false; error: string };

const pagesWord = (n: number) => (n === 1 ? '1 page' : `${n} pages`);

/**
 * Parse a page-range list. Accepted forms, comma/semicolon separated:
 * `5`, `1-3`, `8-` (to the last page), `-4` (from page 1), `last`/`end` as a page.
 * Whitespace is ignored and en/em dashes count as hyphens.
 */
export function parseRanges(input: string, pageCount: number): ParseRangesResult {
  const norm = input.replace(/[‒-―−]/g, '-').trim();
  if (!norm) return { ok: false, error: 'Enter at least one page or range, for example 1-3, 5.' };
  const tokens = norm.split(/[,;]+/).map((t) => t.replace(/\s+/g, '')).filter(Boolean);
  if (tokens.length === 0) return { ok: false, error: 'Enter at least one page or range, for example 1-3, 5.' };

  const num = (s: string, token: string): number | string => {
    if (/^(last|end)$/i.test(s)) return pageCount;
    if (!/^\d+$/.test(s)) return `“${token}” isn't a page number or range. Use forms like 2, 4-6 or 8-.`;
    const n = Number(s);
    if (n < 1) return 'Page numbers start at 1.';
    if (n > pageCount) return `Page ${n} doesn't exist — this PDF has ${pagesWord(pageCount)}.`;
    return n;
  };

  const ranges: PageRange[] = [];
  for (const token of tokens) {
    const parts = token.split('-');
    let from: number | string;
    let to: number | string;
    if (parts.length === 1) {
      from = to = num(parts[0]!, token);
    } else if (parts.length === 2) {
      if (!parts[0] && !parts[1]) return { ok: false, error: `“${token}” is missing its page numbers.` };
      from = parts[0] ? num(parts[0], token) : 1;
      to = parts[1] ? num(parts[1], token) : pageCount;
    } else {
      return { ok: false, error: `“${token}” isn't a page number or range. Use forms like 2, 4-6 or 8-.` };
    }
    if (typeof from === 'string') return { ok: false, error: from };
    if (typeof to === 'string') return { ok: false, error: to };
    if (from > to) return { ok: false, error: `“${token}” goes backwards — did you mean ${to}-${from}?` };
    ranges.push({ from, to });
  }
  return { ok: true, ranges };
}

/** Compact label for a range: `5` or `1-3`. */
export function rangeLabel(r: PageRange): string {
  return r.from === r.to ? `${r.from}` : `${r.from}-${r.to}`;
}

/** Consecutive chunks of `n` pages (the last may be shorter). */
export function everyNPages(pageCount: number, n: number): PageRange[] {
  const size = Math.max(1, Math.floor(n));
  const out: PageRange[] = [];
  for (let from = 1; from <= pageCount; from += size) out.push({ from, to: Math.min(pageCount, from + size - 1) });
  return out;
}

export type SplitMode =
  | { kind: 'ranges'; ranges: PageRange[]; mergeAll?: boolean }
  | { kind: 'every'; n: number; mergeAll?: boolean }
  | { kind: 'extract'; ranges: PageRange[] }
  | { kind: 'each'; mergeAll?: boolean };

export interface SplitFilePlan {
  /** Output file name, e.g. `report-p1-3.pdf`. */
  name: string;
  /** 0-based source page indices, in output order. */
  pages: number[];
}

const indices = (r: PageRange) => Array.from({ length: r.to - r.from + 1 }, (_, i) => r.from - 1 + i);

/** Strip characters that are illegal in file names on common OSes. */
export function safeBaseName(base: string): string {
  return base.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'document';
}

/**
 * Turn a mode into the list of output files. Ranges are kept in the order typed
 * (overlaps allowed — each is its own file); "extract" collects the selected pages
 * once each, in document order, into one PDF. Duplicate names get a ` (2)` suffix.
 */
export function planSplit(mode: SplitMode, pageCount: number, baseName: string): SplitFilePlan[] {
  const base = safeBaseName(baseName);
  let ranges: PageRange[];
  if (mode.kind === 'extract') {
    const set = new Set<number>();
    for (const r of mode.ranges) for (const i of indices(r)) if (i < pageCount) set.add(i);
    const pages = [...set].sort((a, b) => a - b);
    return pages.length ? [{ name: `${base}-extracted.pdf`, pages }] : [];
  }
  if (mode.kind === 'ranges') ranges = mode.ranges;
  else if (mode.kind === 'every') ranges = everyNPages(pageCount, mode.n);
  else ranges = everyNPages(pageCount, 1);
  ranges = ranges.filter((r) => r.from >= 1 && r.to <= pageCount && r.from <= r.to);
  if (ranges.length === 0) return [];

  if (mode.mergeAll) {
    const pages = ranges.flatMap(indices);
    return [{ name: `${base}-${ranges.length === 1 ? `p${rangeLabel(ranges[0]!)}` : 'merged'}.pdf`, pages }];
  }
  const seen = new Map<string, number>();
  return ranges.map((r) => {
    const stem = `${base}-p${rangeLabel(r)}`;
    const k = (seen.get(stem) ?? 0) + 1;
    seen.set(stem, k);
    return { name: k === 1 ? `${stem}.pdf` : `${stem} (${k}).pdf`, pages: indices(r) };
  });
}

export interface SplitOutput {
  name: string;
  bytes: Uint8Array;
  pageCount: number;
  /** Plain-language notes on structure that couldn't be kept as-is. */
  notes?: string[];
}

export interface SplitProgress {
  /** Files finished so far. */
  done: number;
  total: number;
}

/** Thrown when the signal aborts; `name === 'AbortError'` like fetch. */
export class SplitAbortedError extends Error {
  constructor() {
    super('Split cancelled.');
    this.name = 'AbortError';
  }
}

/** Plain-language failure the UI can show as-is. */
export class SplitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SplitError';
  }
}

const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

/** Build each planned file from `source`. */
export async function splitPdf(
  source: Uint8Array,
  plan: SplitFilePlan[],
  opts: { signal?: AbortSignal; onProgress?: (p: SplitProgress) => void; attachments?: boolean } = {},
): Promise<SplitOutput[]> {
  const { signal, onProgress } = opts;
  const check = () => { if (signal?.aborted) throw new SplitAbortedError(); };
  check();
  if (plan.length === 0) throw new SplitError('There are no pages to split. Check your page ranges.');
  const { PDFDocument } = await import('pdf-lib');
  check();
  let src: Awaited<ReturnType<typeof PDFDocument.load>>;
  try {
    src = await PDFDocument.load(source, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw new SplitError("This PDF couldn't be read, so it can't be split. It may be damaged.");
  }
  if (src.isEncrypted) {
    throw new SplitError('This PDF is password-protected, so its pages can’t be copied. Remove the protection first, then try again.');
  }
  const count = src.getPageCount();
  for (const f of plan) {
    const bad = f.pages.find((i) => i < 0 || i >= count);
    if (bad !== undefined) throw new SplitError(`Page ${bad + 1} doesn't exist — this PDF has ${pagesWord(count)}.`);
  }
  const { assembleBytes } = await import('./preserve.ts');

  const out: SplitOutput[] = [];
  onProgress?.({ done: 0, total: plan.length });
  for (const f of plan) {
    check();
    const r = await assembleBytes([src], f.pages.map((page) => ({ source: 0, page })), { attachments: opts.attachments });
    out.push({ name: f.name, bytes: r.bytes, pageCount: r.pageCount, notes: r.notes });
    onProgress?.({ done: out.length, total: plan.length });
    await yieldToUi();
  }
  check();
  return out;
}

/** Pack outputs into a ZIP archive (stored entries). */
export async function zipFiles(files: { name: string; bytes: Uint8Array }[]): Promise<Uint8Array> {
  const { zipSync } = await import('fflate');
  const entries: Record<string, [Uint8Array, { level: 0 }]> = {};
  for (const f of files) entries[f.name] = [f.bytes, { level: 0 }];
  return zipSync(entries);
}
