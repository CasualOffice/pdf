// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Page rendering for tool panels (crop preview, auto-trim): PDFium-WASM — the
 * same engine as the viewer (locked decision #1) — rendering arbitrary bytes
 * off-screen. Lazy subpath so the panels don't pull PDFium glue up front.
 */
import { openPdfiumDocument } from '../textedit-pdfium.ts';

export { renderPageRgba, openPdfiumDocument, PdfPasswordError } from '../textedit-pdfium.ts';

/**
 * Fail-closed check that PDFium reads `after` as the same document as `before`:
 * same page count and the same text on every page (whitespace-normalised).
 * Used after operations that must not change what a reader sees — signing (an
 * incremental update), removing a password. Throws a plain-language Error.
 * `ignoreBlankBefore` skips pages whose SOURCE text is empty.
 */
export async function assertSameDocument(
  before: Uint8Array,
  after: Uint8Array,
  opts: { beforePassword?: string; afterPassword?: string; maxPages?: number; ignoreBlankBefore?: boolean } = {},
): Promise<void> {
  const a = await openPdfiumDocument(before, opts.beforePassword ?? '');
  try {
    let b;
    try {
      b = await openPdfiumDocument(after, opts.afterPassword ?? '');
    } catch {
      throw new Error('the result can’t be opened as a PDF');
    }
    try {
      if (a.pageCount !== b.pageCount) throw new Error(`the result has ${b.pageCount} pages instead of ${a.pageCount}`);
      const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
      const n = Math.min(a.pageCount, opts.maxPages ?? Infinity);
      for (let i = 0; i < n; i++) {
        const before = norm(a.pageText(i));
        // ignoreBlankBefore: the source page reads as nothing (e.g. a file PDFium
        // itself can't decrypt) — there is nothing to compare against.
        if (opts.ignoreBlankBefore && !before) continue;
        if (before !== norm(b.pageText(i))) throw new Error(`page ${i + 1} reads differently in the result`);
      }
    } finally {
      b.close();
    }
  } finally {
    a.close();
  }
}
