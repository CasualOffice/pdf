// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * `@casualoffice/pdf/ocr/convert` — scanned PDF → editable / digital PDF.
 *  - `analyzeScan` + `buildDigitalPdf`: "Recreate as digital document"
 *    (recreate.ts — upright, straightened, re-typeset with real wrapping).
 *  - `convertScannedPdf`: "Keep original look" (editable text over the cleaned
 *    scan) and "Searchable image" (invisible text layer) — editable.ts.
 */
export { analyzeScan, buildDigitalPdf } from './recreate';
export type { AnalyzedPage, AnalyzeResult, AnalyzeOptions, BuildReport, RecreateProgress, FlaggedWord, Figure } from './recreate';
export { convertScannedPdf } from './editable';
export { tablesOfPages, tablesZip, tablesMarkdown, tableCsv, tableMarkdown, tableFileName, pagesToMarkdown } from './table-export';
export type { ExportTable } from './table-export';
export type { ConvertMode, ConvertOptions, ConvertProgress, ConvertResult, UnsureWord } from './editable';

/** A page of `bytes` as a PNG blob `widthPx` wide (previews). */
export async function renderPreview(bytes: Uint8Array, pageIndex: number, widthPx: number): Promise<Blob> {
  const { renderPageImage } = await import('../textedit-pdfium');
  return renderPageImage(bytes, pageIndex, widthPx, { withAnnotations: true });
}
