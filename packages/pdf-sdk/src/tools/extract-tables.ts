// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * "Extract tables" for digital PDFs: the same table detection as Recreate
 * (`ocr/table-core.ts`), fed with the page's real text runs (PDFium, via
 * `extract.ts`) instead of OCR words, plus the page's horizontal and vertical
 * rules (from a render, so drawn lines of any kind count; vertical column lines
 * of a ruled grid decide the columns). Pages without a text layer are
 * reported as scanned (use "Convert scan to editable PDF" for those).
 */
import { detectTables, groupRows, tableRows, type TItem } from '../ocr/table-core';
import type { ExportTable } from '../ocr/table-export';

export { tablesZip, tablesMarkdown, tableCsv, tableMarkdown, tableFileName } from '../ocr/table-export';
export type { ExportTable } from '../ocr/table-export';

export interface ExtractTablesResult {
  tables: ExportTable[];
  /** 1-based pages with no text layer (scans). */
  scanned: number[];
}

export async function extractTables(
  bytes: Uint8Array,
  pages: number[],
  opts: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<ExtractTablesResult> {
  const { extractPageText } = await import('../extract');
  const { renderPageRgba } = await import('../textedit-pdfium');
  const { toGray, boxBlur } = await import('./scan');
  const { findRules, inkMaskFromGray } = await import('../ocr/layout-core');
  const out: ExtractTablesResult = { tables: [], scanned: [] };
  for (let n = 0; n < pages.length; n++) {
    if (opts.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    opts.onProgress?.(n, pages.length);
    const pi = pages[n];
    const pt = await extractPageText(bytes, pi);
    const items: TItem[] = pt.runs
      .filter((r) => r.text.trim())
      .map((r) => ({ text: r.text.trim(), x0: r.frac.x * pt.width, x1: (r.frac.x + r.frac.w) * pt.width, y0: r.frac.y * pt.height, y1: (r.frac.y + r.frac.h) * pt.height, bold: r.fontWeight >= 600 }));
    if (items.reduce((k, it) => k + it.text.length, 0) < 20) { out.scanned.push(pi + 1); continue; }
    const unit = [...items.map((it) => it.y1 - it.y0)].sort((a, b) => a - b)[items.length >> 1] || 12;
    // Horizontal rules (a header rule, row lines) from a light render.
    let rules: { x0: number; x1: number; y: number }[] = [];
    let vrules: { x: number; y0: number; y1: number }[] = [];
    try {
      const k = 1.5;
      const img = await renderPageRgba(bytes, pi, pt.width * k, { withAnnotations: false });
      const gray = toGray(img.rgba, img.width, img.height);
      const ink = inkMaskFromGray(gray, img.width, img.height, boxBlur);
      const segs = findRules(ink, img.width, img.height, Math.max(img.width * 0.1, 4 * unit * k), 3 * unit * k);
      rules = segs.filter((s) => s.dir === 'h').map((s) => ({ x0: s.x0 / k, x1: s.x1 / k, y: (s.y0 + s.y1) / 2 / k }));
      // Column lines of a ruled grid (an invoice): they define the columns.
      vrules = segs.filter((s) => s.dir === 'v').map((s) => ({ x: (s.x0 + s.x1) / 2 / k, y0: s.y0 / k, y1: s.y1 / k }));
    } catch { /* rules are only a hint */ }
    const found = detectTables(groupRows(items), unit, rules, vrules);
    found.forEach((t, i) => out.tables.push({ page: pi + 1, index: i + 1, rows: tableRows(t), header: t.header, align: t.align, inferred: true }));
  }
  opts.onProgress?.(pages.length, pages.length);
  return out;
}
