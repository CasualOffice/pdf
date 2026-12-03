// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * `@casualoffice/pdf/convert` — Office ⇄ PDF, PDF/A and validation.
 * Conversion runs on the user's own machines: the desktop app (LibreOffice on
 * this device) or a self-hosted conversion server (`services/convert`). PDF →
 * Excel runs in the editor itself. See services/convert/README.md.
 */
export * from './formats.ts';
export * from './backend.ts';
export * from './report.ts';
export { layoutGrid, buildXlsx, toCellValue, type Cell, type TextBox } from './xlsx.ts';

import { buildXlsx, layoutGrid, type Cell } from './xlsx.ts';

export interface PdfToExcelResult { bytes: Uint8Array; sheets: number; rows: number; emptyPages: number }

/** PDF → .xlsx on this device: one sheet per page, cells rebuilt from text positions. */
export async function pdfToExcel(
  pdf: Uint8Array,
  opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<PdfToExcelResult> {
  const { openPdfiumDocument, listTextRuns } = await import('../textedit-pdfium');
  const doc = await openPdfiumDocument(pdf);
  const total = doc.pageCount;
  doc.close();
  const sheets: { name: string; rows: Cell[][] }[] = [];
  let rows = 0;
  let emptyPages = 0;
  for (let i = 0; i < total; i++) {
    if (opts.signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    const runs = await listTextRuns(pdf, i);
    const grid = layoutGrid(runs);
    if (!grid.length) emptyPages++;
    rows += grid.length;
    sheets.push({ name: `Page ${i + 1}`, rows: grid });
    opts.onProgress?.(i + 1, total);
    await new Promise((r) => setTimeout(r, 0));
  }
  return { bytes: buildXlsx(sheets), sheets: sheets.length, rows, emptyPages };
}
