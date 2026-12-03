// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * PDF merge via pdf-lib. Lazy-loads pdf-lib so the ~437 KB chunk is only
 * fetched when this function is first called (same pattern as page-furniture.ts
 * and redact.ts). Pure bytes-in / bytes-out — no EmbedPDF dependency.
 */

export interface MergeOptions {
  /** Where to insert the secondary document's pages. Default: 'append'. */
  position?: 'append' | 'prepend';
  /**
   * 0-based page indices from the secondary doc to include.
   * Omit to include all pages.
   */
  pages?: number[];
}

/**
 * Merge `secondary` pages into `primary`, returning new PDF bytes.
 *
 * The merged document contains all of `primary`'s pages with `secondary`'s
 * selected pages either prepended or appended. Built with `assemblePdf`
 * (tools/preserve.ts): BOTH documents' form fields stay live in one /AcroForm
 * (clashing names renamed), both outlines are kept and remapped, the inserted
 * pages' links point at their new page numbers, and the primary's metadata,
 * tags, labels, attachments and layers are kept.
 */
export async function mergePdfs(
  primary: Uint8Array,
  secondary: Uint8Array,
  options: MergeOptions = {},
): Promise<Uint8Array> {
  return (await mergePdfsWithNotes(primary, secondary, options)).bytes;
}

/** `mergePdfs` plus plain-language notes on anything that couldn't be kept. */
export async function mergePdfsWithNotes(
  primary: Uint8Array,
  secondary: Uint8Array,
  options: MergeOptions = {},
): Promise<{ bytes: Uint8Array; notes: string[] }> {
  const { PDFDocument } = await import('pdf-lib');
  const { assembleBytes } = await import('./tools/preserve.ts');
  const { position = 'append', pages: pageFilter } = options;

  const [primaryDoc, secondaryDoc] = await Promise.all([
    PDFDocument.load(primary, { ignoreEncryption: true, updateMetadata: false }),
    PDFDocument.load(secondary, { ignoreEncryption: true, updateMetadata: false }),
  ]);

  const secondaryPageCount = secondaryDoc.getPageCount();
  const indices = pageFilter ?? Array.from({ length: secondaryPageCount }, (_, i) => i);
  const validIndices = indices.filter((i) => i >= 0 && i < secondaryPageCount);
  const own = primaryDoc.getPageIndices().map((page) => ({ source: 0, page }));
  const added = validIndices.map((page) => ({ source: 1, page }));
  const picks = position === 'prepend' ? [...added, ...own] : [...own, ...added];
  const r = await assembleBytes([primaryDoc, secondaryDoc], picks, { metadataFrom: 0 });
  return { bytes: r.bytes, notes: r.notes };
}

/** Number of pages in a PDF (lazy pdf-lib, same chunk as the merge). */
export async function countPages(bytes: Uint8Array): Promise<number> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPageCount();
}
