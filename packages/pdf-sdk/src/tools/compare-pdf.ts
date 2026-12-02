// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Compare two PDFs on this device (PDFium for text + renders; the diff itself is
 * the pure `compare.ts`). Two modes, as in iLovePDF:
 *  - `compareText`  — word-level changes with their pages;
 *  - `PdfComparison.overlay(page)` — a pixel-diff composite of one page pair.
 *
 * Both documents stay open in PDFium while a comparison is shown; call
 * `close()` when done (the panel does this on unmount).
 */
import { openPdfiumDocument, PdfPasswordError, type PdfiumDocument } from '../textedit-pdfium';
import { compareTexts, pixelDiff, type PixelComparison, type TextComparison } from './compare';

export { PdfPasswordError };
export type { TextComparison, TextChange, DiffSegment, PixelComparison, Region } from './compare';

export class CompareCancelled extends Error {
  constructor() { super('Comparison cancelled.'); this.name = 'CompareCancelled'; }
}

export interface PdfComparison {
  pageCountA: number;
  pageCountB: number;
  text: TextComparison;
  /** Visual overlay of page `index` (0-based) of A vs the same page of B, rendered
   *  at `widthPx`. A page missing on one side compares against a blank page. */
  overlay(index: number, widthPx?: number): PixelComparison;
  close(): void;
}

const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Open both documents and diff their text. `onProgress(done, total)` is called
 * per page read; aborting `signal` stops at the next page with `CompareCancelled`.
 * Throws `PdfPasswordError` (with `which`) when a document needs a password.
 */
export async function comparePdfs(
  original: Uint8Array,
  revised: Uint8Array,
  opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void; passwordA?: string; passwordB?: string } = {},
): Promise<PdfComparison> {
  let a: PdfiumDocument | null = null;
  let b: PdfiumDocument | null = null;
  try {
    try { a = await openPdfiumDocument(original, opts.passwordA); } catch (e) { if (e instanceof PdfPasswordError) Object.assign(e, { which: 'original' }); throw e; }
    try { b = await openPdfiumDocument(revised, opts.passwordB); } catch (e) { if (e instanceof PdfPasswordError) Object.assign(e, { which: 'revised' }); throw e; }
    const total = a.pageCount + b.pageCount;
    const read = async (doc: PdfiumDocument, base: number) => {
      const out: string[] = [];
      for (let i = 0; i < doc.pageCount; i++) {
        if (opts.signal?.aborted) throw new CompareCancelled();
        out.push(doc.pageText(i));
        opts.onProgress?.(base + i + 1, total);
        if (i % 4 === 3) await yieldToUi();
      }
      return out;
    };
    const textA = await read(a, 0);
    const textB = await read(b, a.pageCount);
    if (opts.signal?.aborted) throw new CompareCancelled();
    await yieldToUi();
    const text = compareTexts(textA, textB);
    const A = a;
    const B = b;
    return {
      pageCountA: A.pageCount,
      pageCountB: B.pageCount,
      text,
      overlay(index, widthPx = 900) {
        const blank = (h: number) => {
          const data = new Uint8ClampedArray(widthPx * h * 4).fill(255);
          return { width: widthPx, height: h, data };
        };
        const ra = index < A.pageCount ? A.renderPage(index, widthPx) : null;
        const rb = index < B.pageCount ? B.renderPage(index, widthPx) : null;
        return pixelDiff(ra ?? blank(rb!.height), rb ?? blank(ra!.height));
      },
      close() { A.close(); B.close(); },
    };
  } catch (e) {
    a?.close();
    b?.close();
    throw e;
  }
}
