// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Print with options — builds a PRINT-READY PDF the browser (or the desktop
 * shell) then prints as-is:
 *  - a page subset (all / current / a range — the caller resolves it to pages);
 *  - 1, 2 or 4 pages per sheet (reuses layout.ts' N-up grid + placement maths);
 *  - fit to paper (A4 / Letter, oriented like the page) or actual size;
 *  - comments & markups on or off (form field values always print, like
 *    Acrobat's "Document" vs "Document and markups").
 * Comments and form values are drawn into the page content first (flatten), so
 * every printer prints exactly what the preview shows. Vector throughout (pages
 * are placed as Form XObjects — text stays sharp). Nothing leaves the device.
 */
import { PAPER, nupCells, nupGrid, placeInCell } from './layout.ts';
import { loadPdf } from './pageedit-util.ts';

export type PagesPerSheet = 1 | 2 | 4;
export interface PrintOptions {
  /** 1-based page numbers, in print order. */
  pages: number[];
  perSheet: PagesPerSheet;
  /** `fit` scales each page onto `paper`; `actual` keeps 100 % (1 per sheet only). */
  scale: 'fit' | 'actual';
  /** Paper for `fit` / N-up: a key of PAPER (default 'a4'). */
  paper?: string;
  /** Print comments, markups and stamps (default true). */
  annotations?: boolean;
}

/** Sheets needed for `pageCount` pages at `perSheet`. */
export function sheetCount(pageCount: number, perSheet: PagesPerSheet): number {
  return Math.ceil(Math.max(0, pageCount) / perSheet);
}

export async function buildPrintPdf(src: Uint8Array, o: PrintOptions): Promise<{ bytes: Uint8Array; sheets: number; pages: number }> {
  const lib = await import('pdf-lib');
  const { PDFDocument, PDFName, PDFArray, PDFDict, degrees } = lib;
  const doc = await loadPdf(src);
  const n = doc.getPageCount();
  const pages = o.pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= n);
  if (!pages.length) throw new Error('Choose at least one page to print.');
  const annotations = o.annotations !== false;

  // 1. The chosen pages only (copyPages keeps each page's boxes, /Rotate, annots).
  const subset = await PDFDocument.create({ updateMetadata: false });
  const copied = await subset.copyPages(doc, pages.map((p) => p - 1));
  copied.forEach((p) => subset.addPage(p));
  // Comments off: drop markup annotations, keep form widgets (their values print).
  if (!annotations) {
    for (const page of subset.getPages()) {
      const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!annots) continue;
      const keep = annots.asArray().filter((ref) => {
        const d = subset.context.lookupMaybe(ref, PDFDict);
        return d?.get(PDFName.of('Subtype'))?.toString() === '/Widget';
      });
      if (keep.length) page.node.set(PDFName.of('Annots'), subset.context.obj(keep));
      else page.node.delete(PDFName.of('Annots'));
    }
  }
  let flat = await subset.save({ useObjectStreams: false });
  // 2. Draw comments + form values into the content (best effort).
  try {
    const { flattenPdf } = await import('./flatten.ts');
    flat = (await flattenPdf(flat, { forms: true, annotations })).bytes;
  } catch { /* print the content as it is */ }

  // 3. Lay out onto sheets.
  const srcDoc = await loadPdf(flat);
  const out = await PDFDocument.create({ updateMetadata: false });
  out.setProducer('Casual PDF');
  const title = doc.getTitle();
  if (title) out.setTitle(title);
  const srcPages = srcDoc.getPages();
  const boxes = srcPages.map((p) => { const c = p.getCropBox(); return { left: c.x, bottom: c.y, right: c.x + c.width, top: c.y + c.height }; });
  const embedded = await out.embedPages(srcPages, boxes);
  const info = srcPages.map((p, i) => ({ w: p.getCropBox().width, h: p.getCropBox().height, rotation: p.getRotation().angle, e: embedded[i]! }));
  const visual = (p: { w: number; h: number; rotation: number }) => {
    const swap = (((p.rotation % 360) + 360) % 360) % 180 === 90;
    return swap ? { vw: p.h, vh: p.w } : { vw: p.w, vh: p.h };
  };
  const paper = PAPER[o.paper ?? 'a4'] ?? PAPER.a4!;
  const margin = 18;

  if (o.perSheet === 1) {
    for (const p of info) {
      const { vw, vh } = visual(p);
      let W: number, H: number, cell;
      if (o.scale === 'actual') {
        W = vw; H = vh;
        cell = { x: 0, y: 0, w: W, h: H };
      } else {
        const landscape = vw > vh;
        W = landscape ? paper.height : paper.width;
        H = landscape ? paper.width : paper.height;
        cell = { x: margin, y: margin, w: W - 2 * margin, h: H - 2 * margin };
      }
      const pl = placeInCell(p.w, p.h, p.rotation, cell);
      out.addPage([W, H]).drawPage(p.e, { x: pl.x, y: pl.y, xScale: pl.xScale, yScale: pl.yScale, rotate: degrees(pl.rotate) });
    }
    return { bytes: await out.save({ useObjectStreams: true }), sheets: info.length, pages: info.length };
  }

  const { cols, rows, landscape } = nupGrid(o.perSheet);
  const W = landscape ? paper.height : paper.width;
  const H = landscape ? paper.width : paper.height;
  const cells = nupCells(W, H, cols, rows, 'across', margin, 9);
  const sheets = sheetCount(info.length, o.perSheet);
  for (let s = 0; s < sheets; s++) {
    const sheet = out.addPage([W, H]);
    for (let k = 0; k < o.perSheet; k++) {
      const p = info[s * o.perSheet + k];
      if (!p) break;
      const pl = placeInCell(p.w, p.h, p.rotation, cells[k]!);
      sheet.drawPage(p.e, { x: pl.x, y: pl.y, xScale: pl.xScale, yScale: pl.yScale, rotate: degrees(pl.rotate) });
    }
  }
  return { bytes: await out.save({ useObjectStreams: true }), sheets, pages: info.length };
}
