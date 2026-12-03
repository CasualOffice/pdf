// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Remove blank pages + Alternate & mix.
 *
 *  - **Blank detection** renders each page small (PDFium, the viewer's engine —
 *    annotations included) and measures "ink": the share of pixels that differ
 *    clearly from the page's paper colour (its median luminance), ignoring a thin
 *    border where scanners leave edge shadows. A page is blank when its ink share
 *    is at or below the sensitivity threshold. Scoring is pure + unit-tested.
 *  - **Alternate & mix** interleaves two page sequences (two PDFs, or a duplex
 *    scan's fronts + backs in one PDF), each optionally reversed, taking N pages
 *    from each in turn. Leftover pages from the longer side go at the end.
 */
import type { PDFDocument } from 'pdf-lib';
import { loadPdf } from './pageedit-util.ts';

export class PagesAbortedError extends Error {
  constructor() { super('Cancelled.'); this.name = 'AbortError'; }
}

// ─── Blank pages ────────────────────────────────────────────────────────────

/**
 * Pure: ink share (0..1) of an RGBA image. `border` = fraction of each edge
 * ignored; `delta` = luminance distance from the paper colour that counts as ink.
 */
export function inkRatio(rgba: ArrayLike<number>, width: number, height: number, opts: { border?: number; delta?: number } = {}): number {
  const border = opts.border ?? 0.04;
  const delta = opts.delta ?? 48;
  const x0 = Math.floor(width * border), x1 = Math.ceil(width * (1 - border));
  const y0 = Math.floor(height * border), y1 = Math.ceil(height * (1 - border));
  const hist = new Uint32Array(256);
  const lum = (i: number) => (rgba[i]! * 77 + rgba[i + 1]! * 150 + rgba[i + 2]! * 29) >> 8;
  let total = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { hist[lum((y * width + x) * 4)]!++; total++; }
  if (!total) return 0;
  // Paper colour = median luminance (robust to text, works for tinted scans).
  let acc = 0, median = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]!; if (acc * 2 >= total) { median = v; break; } }
  let ink = 0;
  for (let v = 0; v < 256; v++) if (Math.abs(v - median) > delta) ink += hist[v]!;
  return ink / total;
}

/** Pure: 1-based pages whose score ≤ threshold, minus pages to keep. */
export function blankPages(scores: number[], threshold: number, keep: Set<number> = new Set()): number[] {
  const out: number[] = [];
  scores.forEach((s, i) => { if (s <= threshold && !keep.has(i + 1)) out.push(i + 1); });
  return out;
}

export interface PageScan {
  /** Ink share per page (0..1). */
  scores: number[];
  /** 1-based pages that carry visible annotations (not links/popups). */
  annotated: number[];
  /** Small thumbnails (RGBA), same order as `scores`. */
  thumbs: { width: number; height: number; rgba: Uint8ClampedArray }[];
}

const THUMB_W = 96;

/** Render every page small and score it. */
export async function scanPages(src: Uint8Array, opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<PageScan> {
  const doc = await loadPdf(src); // also validates + fails clearly on encryption
  const annotated = annotatedPages(doc, await import('pdf-lib'));
  const { openRenderDoc } = await import('../textedit-pdfium.ts');
  const r = await openRenderDoc(src);
  try {
    const scores: number[] = [], thumbs: PageScan['thumbs'] = [];
    for (let i = 0; i < r.pageCount; i++) {
      if (opts.signal?.aborted) throw new PagesAbortedError();
      const { width, height } = r.pageSize(i);
      const h = Math.max(1, Math.round((THUMB_W * height) / Math.max(1, width)));
      const img = r.renderPage(i, THUMB_W, Math.min(h, THUMB_W * 4));
      scores.push(inkRatio(img.rgba, img.width, img.height));
      thumbs.push(img);
      opts.onProgress?.(i + 1, r.pageCount);
      if (i % 4 === 3) await new Promise((res) => setTimeout(res, 0));
    }
    return { scores, annotated, thumbs };
  } finally {
    r.close();
  }
}

function annotatedPages(doc: PDFDocument, lib: typeof import('pdf-lib')): number[] {
  const { PDFName, PDFDict } = lib;
  const out: number[] = [];
  doc.getPages().forEach((p, i) => {
    const annots = p.node.Annots();
    if (!annots) return;
    for (let k = 0; k < annots.size(); k++) {
      const st = annots.lookupMaybe(k, PDFDict)?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString();
      if (st && st !== '/Link' && st !== '/Popup') { out.push(i + 1); return; }
    }
  });
  return out;
}

/** Remove 1-based pages. Refuses to remove every page. Bookmarks, links and
 *  tags that pointed at a removed page are removed with it; the form, labels,
 *  attachments etc. stay (preserve.ts). */
export async function removePages(src: Uint8Array, pages: number[]): Promise<{ bytes: Uint8Array; removed: number; pageCount: number; notes: string[] }> {
  const doc = await loadPdf(src);
  const n = doc.getPageCount();
  const set = new Set([...new Set(pages)].filter((p) => p >= 1 && p <= n));
  if (!set.size) throw new Error('No pages were selected to remove.');
  if (set.size >= n) throw new Error('Every page would be removed. Keep at least one page.');
  const { assembleBytes } = await import('./preserve.ts');
  const picks = doc.getPageIndices().filter((i) => !set.has(i + 1)).map((page) => ({ source: 0, page }));
  const r = await assembleBytes([doc], picks);
  return { bytes: r.bytes, removed: set.size, pageCount: r.pageCount, notes: r.notes };
}

// ─── Alternate & mix ────────────────────────────────────────────────────────

export interface MixOptions {
  reverseA?: boolean;
  reverseB?: boolean;
  /** Pages taken from each side per turn, default 1. */
  takeA?: number;
  takeB?: number;
}

/** Pure: the output order as [side, 0-based index] pairs. */
export function mixOrder(nA: number, nB: number, o: MixOptions = {}): ['a' | 'b', number][] {
  const a = Array.from({ length: nA }, (_, i) => i);
  const b = Array.from({ length: nB }, (_, i) => i);
  if (o.reverseA) a.reverse();
  if (o.reverseB) b.reverse();
  const ta = Math.max(1, Math.floor(o.takeA ?? 1)), tb = Math.max(1, Math.floor(o.takeB ?? 1));
  const out: ['a' | 'b', number][] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    for (let k = 0; k < ta && i < a.length; k++) out.push(['a', a[i++]!]);
    for (let k = 0; k < tb && j < b.length; k++) out.push(['b', b[j++]!]);
  }
  return out;
}

/**
 * Pure: a single duplex-scanned file (all fronts, then all backs) as two sides.
 * The first ⌈n/2⌉ pages are fronts. Returns the 0-based indices of each side.
 */
export function duplexSides(n: number): { fronts: number[]; backs: number[] } {
  const half = Math.ceil(n / 2);
  return { fronts: Array.from({ length: half }, (_, i) => i), backs: Array.from({ length: n - half }, (_, i) => half + i) };
}

/** Interleave two PDFs (or, with `b` omitted, the fronts/backs halves of `a`).
 *  Both documents' forms, bookmarks, attachments, tags… are kept (preserve.ts). */
export async function alternateMix(a: Uint8Array, b: Uint8Array | null, o: MixOptions = {}): Promise<{ bytes: Uint8Array; pageCount: number; fromA: number; fromB: number; notes: string[] }> {
  const docA = await loadPdf(a);
  let docB: PDFDocument;
  try {
    docB = b ? await loadPdf(b) : docA;
  } catch (e) {
    throw new Error(`The second file: ${(e as Error).message}`);
  }
  let sideA: number[], sideB: number[];
  if (b) {
    sideA = docA.getPageIndices();
    sideB = docB.getPageIndices();
  } else {
    if (docA.getPageCount() < 2) throw new Error('This document has only one page, so there is nothing to mix.');
    const s = duplexSides(docA.getPageCount());
    sideA = s.fronts;
    sideB = s.backs;
  }
  const order = mixOrder(sideA.length, sideB.length, o);
  const { assembleBytes } = await import('./preserve.ts');
  const sources = b ? [docA, docB] : [docA];
  const picks = order.map(([side, i]) => (side === 'a' ? { source: 0, page: sideA[i]! } : { source: b ? 1 : 0, page: sideB[i]! }));
  const r = await assembleBytes(sources, picks);
  return { bytes: r.bytes, pageCount: r.pageCount, fromA: sideA.length, fromB: sideB.length, notes: r.notes };
}
