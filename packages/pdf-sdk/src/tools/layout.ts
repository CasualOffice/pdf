// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Page layout tools — N-up, booklet imposition, resize pages.
 *
 *  - **N-up / booklet** place each source page on a new sheet as a Form XObject
 *    (`embedPages`, vector — text stays text, nothing is rasterised). Pages are
 *    placed AS DISPLAYED (their /Rotate applied) over their visible area
 *    (CropBox). Annotations/form fields are drawn into the content first
 *    (flatten) so comments and filled values aren't lost on the new sheets.
 *  - **Resize** keeps each page object (links, annotations, fields survive):
 *    the content stream is wrapped in one `cm` transform, annotation geometry is
 *    transformed the same way, and the boxes are set to the new size.
 *
 * Planning (grid cells, booklet order, fit/fill/stretch transforms) is pure and
 * unit-tested. Every result is a full rewrite (signatures are invalidated).
 */
import type { PDFDocument, PDFEmbeddedPage, PDFPage } from 'pdf-lib';
import { loadPdf, savePdf } from './pageedit-util.ts';

export class LayoutAbortedError extends Error {
  constructor() { super('Cancelled.'); this.name = 'AbortError'; }
}

const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

// ─── Paper sizes ────────────────────────────────────────────────────────────

/** Portrait sizes in points. */
export const PAPER: Record<string, { label: string; width: number; height: number }> = {
  a4: { label: 'A4', width: 595.28, height: 841.89 },
  a3: { label: 'A3', width: 841.89, height: 1190.55 },
  a5: { label: 'A5', width: 419.53, height: 595.28 },
  letter: { label: 'Letter', width: 612, height: 792 },
  legal: { label: 'Legal', width: 612, height: 1008 },
  tabloid: { label: 'Tabloid', width: 792, height: 1224 },
};

export const MM = 72 / 25.4;

// ─── N-up ───────────────────────────────────────────────────────────────────

export type NupCount = 2 | 4 | 6 | 9;
export type NupOrder = 'across' | 'down' | 'across-rtl' | 'down-rtl';

/** Columns × rows for a count, for a PORTRAIT sheet (2 and 6 use landscape sheets). */
export function nupGrid(n: NupCount): { cols: number; rows: number; landscape: boolean } {
  switch (n) {
    case 2: return { cols: 2, rows: 1, landscape: true };
    case 4: return { cols: 2, rows: 2, landscape: false };
    case 6: return { cols: 3, rows: 2, landscape: true };
    default: return { cols: 3, rows: 3, landscape: false };
  }
}

export interface Cell { x: number; y: number; w: number; h: number }

/**
 * Pure: the cells of a sheet `W×H` (pt) in placement order. `margin` is the outer
 * margin and `gap` the space between cells. Order: across = rows left→right,
 * top→bottom; down = columns top→bottom; `-rtl` mirrors horizontally.
 */
export function nupCells(W: number, H: number, cols: number, rows: number, order: NupOrder, margin: number, gap: number): Cell[] {
  const cw = (W - 2 * margin - (cols - 1) * gap) / cols;
  const ch = (H - 2 * margin - (rows - 1) * gap) / rows;
  if (!(cw > 1 && ch > 1)) throw new Error('The margins are too large for this sheet size. Make them smaller.');
  const rtl = order.endsWith('rtl');
  const cell = (c: number, r: number): Cell => {
    const col = rtl ? cols - 1 - c : c;
    return { x: margin + col * (cw + gap), y: H - margin - (r + 1) * ch - r * gap, w: cw, h: ch };
  };
  const out: Cell[] = [];
  if (order.startsWith('across')) for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push(cell(c, r));
  else for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) out.push(cell(c, r));
  return out;
}

export interface Placement {
  /** pdf-lib drawPage args: x, y, xScale, yScale, rotate (deg, counter-clockwise). */
  x: number; y: number; xScale: number; yScale: number; rotate: number;
  /** Where the page ends up (visual), for borders/tests. */
  box: Cell;
}

/**
 * Pure: draw args placing a page (native size `w×h`, `/Rotate` = `rotation`) into
 * `cell`. `fit`: uniform, centred, whole page visible; `fill`: uniform, covers the
 * cell (overflow is clipped by the caller); `stretch`: non-uniform, exact fill.
 */
export function placeInCell(w: number, h: number, rotation: number, cell: Cell, mode: 'fit' | 'fill' | 'stretch' = 'fit'): Placement {
  const rot = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  const swap = rot === 90 || rot === 270;
  const vw = swap ? h : w, vh = swap ? w : h;
  let sx: number, sy: number;
  if (mode === 'stretch') { sx = cell.w / vw; sy = cell.h / vh; } else {
    const s = mode === 'fill' ? Math.max(cell.w / vw, cell.h / vh) : Math.min(cell.w / vw, cell.h / vh);
    sx = sy = s;
  }
  const bw = vw * sx, bh = vh * sy;
  const bx = cell.x + (cell.w - bw) / 2, by = cell.y + (cell.h - bh) / 2;
  // drawPage rotates counter-clockwise about (x,y); /Rotate is clockwise.
  // Visual x-scale applies to the native axis that ends up horizontal.
  const [xs, ys] = swap ? [sy, sx] : [sx, sy];
  let x = bx, y = by;
  if (rot === 90) { y = by + bh; } // native (u,v)→(v,-u)
  else if (rot === 180) { x = bx + bw; y = by + bh; }
  else if (rot === 270) { x = bx + bw; }
  return { x, y, xScale: xs, yScale: ys, rotate: -rot, box: { x: bx, y: by, w: bw, h: bh } };
}

interface SourcePage { w: number; h: number; rotation: number; embedded: PDFEmbeddedPage }

async function prepareSource(src: Uint8Array): Promise<{ out: PDFDocument; pages: SourcePage[]; doc: PDFDocument }> {
  // Draw comments + filled form values into the content first so they survive.
  let flat = src;
  try {
    const { flattenPdf } = await import('./flatten.ts');
    flat = (await flattenPdf(src, { forms: true, annotations: true })).bytes;
  } catch { /* best effort: lay out the content as-is */ }
  const doc = await loadPdf(flat);
  const { PDFDocument } = await import('pdf-lib');
  const out = await PDFDocument.create({ updateMetadata: false });
  const srcPages = doc.getPages();
  if (!srcPages.length) throw new Error('This PDF has no pages.');
  const boxes = srcPages.map((p) => { const c = p.getCropBox(); return { left: c.x, bottom: c.y, right: c.x + c.width, top: c.y + c.height }; });
  const embedded = await out.embedPages(srcPages, boxes);
  return {
    out,
    doc,
    pages: srcPages.map((p, i) => ({ w: p.getCropBox().width, h: p.getCropBox().height, rotation: p.getRotation().angle, embedded: embedded[i]! })),
  };
}

/** The sheet size: an explicit paper, or the first page's displayed size. */
function sheetFor(paper: string | undefined, first: { w: number; h: number; rotation: number }, landscape: boolean): { W: number; H: number } {
  let w: number, h: number;
  if (paper && PAPER[paper]) ({ width: w, height: h } = PAPER[paper]!);
  else {
    const swap = (((first.rotation % 360) + 360) % 360) % 180 === 90;
    const vw = swap ? first.h : first.w, vh = swap ? first.w : first.h;
    w = Math.min(vw, vh); h = Math.max(vw, vh);
  }
  return landscape ? { W: Math.max(w, h), H: Math.min(w, h) } : { W: Math.min(w, h), H: Math.max(w, h) };
}

export interface NupOptions {
  perSheet: NupCount;
  order?: NupOrder;
  /** Outer margin and gap between pages, pt. Default 18 / 9. */
  margin?: number;
  gap?: number;
  /** Draw a thin border around each page. */
  border?: boolean;
  /** Paper key from PAPER, or undefined = same as the first page. */
  paper?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export async function nUp(src: Uint8Array, o: NupOptions): Promise<{ bytes: Uint8Array; sheets: number; pages: number; notes: string[] }> {
  const { rgb, degrees } = await import('pdf-lib');
  const { out, pages, doc } = await prepareSource(src);
  const { cols, rows, landscape } = nupGrid(o.perSheet);
  const { W, H } = sheetFor(o.paper, pages[0]!, landscape);
  const cells = nupCells(W, H, cols, rows, o.order ?? 'across', o.margin ?? 18, o.gap ?? 9);
  const sheets = Math.ceil(pages.length / o.perSheet);
  for (let s = 0; s < sheets; s++) {
    if (o.signal?.aborted) throw new LayoutAbortedError();
    const sheet = out.addPage([W, H]);
    for (let k = 0; k < o.perSheet; k++) {
      const p = pages[s * o.perSheet + k];
      if (!p) break;
      const pl = placeInCell(p.w, p.h, p.rotation, cells[k]!);
      sheet.drawPage(p.embedded, { x: pl.x, y: pl.y, xScale: pl.xScale, yScale: pl.yScale, rotate: degrees(pl.rotate) });
      if (o.border) sheet.drawRectangle({ x: pl.box.x, y: pl.box.y, width: pl.box.w, height: pl.box.h, borderColor: rgb(0.55, 0.55, 0.55), borderWidth: 0.5 });
    }
    o.onProgress?.(s + 1, sheets);
    if (s % 8 === 7) await yieldToUi();
  }
  // Bookmarks (→ the sheet), attachments, layers, /Lang, metadata (preserve.ts).
  const { carryToImposed } = await import('./preserve.ts');
  const notes = await carryToImposed(out, doc, pages.map((_, i) => Math.floor(i / o.perSheet)));
  return { bytes: await out.save({ useObjectStreams: true }), sheets, pages: pages.length, notes };
}

// ─── Booklet ────────────────────────────────────────────────────────────────

/**
 * Pure saddle-stitch imposition for `n` pages (padded to a multiple of 4 with
 * blanks = null). Returns sheet SIDES in print order, each [left, right] as
 * 0-based page indices. Print double-sided (flip on short edge), fold, staple.
 * `rtl` = right-to-left binding (Arabic/Hebrew/manga): left/right swap.
 */
export function bookletOrder(n: number, rtl = false): [number | null, number | null][] {
  const total = Math.ceil(Math.max(1, n) / 4) * 4;
  const at = (i: number) => (i < n ? i : null);
  const sides: [number | null, number | null][] = [];
  for (let s = 0; s < total / 4; s++) {
    const front: [number | null, number | null] = [at(total - 1 - 2 * s), at(2 * s)];
    const back: [number | null, number | null] = [at(2 * s + 1), at(total - 2 - 2 * s)];
    sides.push(rtl ? [front[1], front[0]] : front, rtl ? [back[1], back[0]] : back);
  }
  return sides;
}

export interface BookletOptions {
  rtl?: boolean;
  /** Paper key for the printed sheet (landscape), or undefined = two pages side by side. */
  paper?: string;
  margin?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export async function booklet(src: Uint8Array, o: BookletOptions = {}): Promise<{ bytes: Uint8Array; sides: number; blanks: number; notes: string[] }> {
  const { degrees } = await import('pdf-lib');
  const { out, pages, doc } = await prepareSource(src);
  const order = bookletOrder(pages.length, o.rtl);
  let W: number, H: number;
  if (o.paper && PAPER[o.paper]) ({ W, H } = sheetFor(o.paper, pages[0]!, true));
  else { const s = sheetFor(undefined, pages[0]!, false); W = s.W * 2; H = s.H; }
  const cells = nupCells(W, H, 2, 1, 'across', o.margin ?? 0, 0);
  order.forEach(([l, r], i) => {
    if (o.signal?.aborted) throw new LayoutAbortedError();
    const sheet = out.addPage([W, H]);
    [l, r].forEach((idx, k) => {
      if (idx == null) return;
      const p = pages[idx]!;
      const pl = placeInCell(p.w, p.h, p.rotation, cells[k]!);
      sheet.drawPage(p.embedded, { x: pl.x, y: pl.y, xScale: pl.xScale, yScale: pl.yScale, rotate: degrees(pl.rotate) });
    });
    o.onProgress?.(i + 1, order.length);
  });
  const blanks = order.length * 2 - pages.length;
  const sheetOf: (number | null)[] = pages.map(() => null);
  order.forEach(([l, r], i) => { for (const idx of [l, r]) if (idx != null) sheetOf[idx] = i; });
  const { carryToImposed } = await import('./preserve.ts');
  const notes = await carryToImposed(out, doc, sheetOf);
  return { bytes: await out.save({ useObjectStreams: true }), sides: order.length, blanks, notes };
}

// ─── Resize ─────────────────────────────────────────────────────────────────

export type ResizeMode = 'fit' | 'fill' | 'stretch';

export interface ResizeOptions {
  /** Target size in pt, portrait (w ≤ h is not required). */
  width: number;
  height: number;
  mode?: ResizeMode;
  /** Turn the target to match each page's orientation (landscape stays landscape). */
  keepOrientation?: boolean;
  /** 1-based pages; default all. */
  pages?: number[];
  signal?: AbortSignal;
}

/**
 * Pure: the content transform for resizing one page. Inputs in the page's own
 * (native) space: visible box `box`, `/Rotate`. Returns the new native size and
 * the affine `[a,b,c,d,e,f]` (no rotation — only scale + translate in native
 * space, since the target size is mapped into native orientation).
 */
export function resizeTransform(
  box: { x: number; y: number; width: number; height: number },
  rotation: number,
  target: { width: number; height: number },
  mode: ResizeMode,
  keepOrientation: boolean,
): { nativeW: number; nativeH: number; m: [number, number, number, number, number, number] } {
  const rot = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  const swap = rot === 90 || rot === 270;
  // Target in VISUAL space.
  let tw = target.width, th = target.height;
  const vw = swap ? box.height : box.width, vh = swap ? box.width : box.height;
  if (keepOrientation && (vw > vh) !== (tw > th) && vw !== vh) [tw, th] = [th, tw];
  // Back to native space.
  const nativeW = swap ? th : tw, nativeH = swap ? tw : th;
  let sx = nativeW / box.width, sy = nativeH / box.height;
  if (mode !== 'stretch') { const s = mode === 'fill' ? Math.max(sx, sy) : Math.min(sx, sy); sx = sy = s; }
  const e = (nativeW - box.width * sx) / 2 - box.x * sx;
  const f = (nativeH - box.height * sy) / 2 - box.y * sy;
  return { nativeW, nativeH, m: [sx, 0, 0, sy, e, f] };
}

export async function resizePages(src: Uint8Array, o: ResizeOptions): Promise<{ bytes: Uint8Array; resized: number }> {
  if (!(o.width >= 36 && o.height >= 36)) throw new Error('Pages must be at least 0.5 inch (13 mm) on each side.');
  if (o.width > 14400 || o.height > 14400) throw new Error('That size is larger than PDF allows (200 inches / 5 m).');
  const lib = await import('pdf-lib');
  const { PDFName, PDFArray, PDFDict, PDFNumber } = lib;
  const doc = await loadPdf(src);
  const want = o.pages ? new Set(o.pages) : null;
  let resized = 0;
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    if (o.signal?.aborted) throw new LayoutAbortedError();
    if (want && !want.has(i + 1)) continue;
    const page = pages[i]!;
    const { nativeW, nativeH, m } = resizeTransform(page.getCropBox(), page.getRotation().angle, o, o.mode ?? 'fit', o.keepOrientation ?? true);
    wrapContent(doc, page, lib, `q ${m.map((n) => +n.toFixed(6)).join(' ')} cm\n`, '\nQ\n');
    const rot = page.getRotation();
    page.setMediaBox(0, 0, nativeW, nativeH);
    page.setCropBox(0, 0, nativeW, nativeH);
    for (const k of ['BleedBox', 'TrimBox', 'ArtBox']) page.node.delete(PDFName.of(k));
    page.setRotation(rot);
    // Same transform on annotation geometry (appearances re-fit to /Rect).
    const [sx, , , sy, e, f] = m;
    const tx = (x: number) => x * sx + e, ty = (y: number) => y * sy + f;
    const annots = page.node.Annots();
    for (let k = 0; annots && k < annots.size(); k++) {
      const a = annots.lookupMaybe(k, PDFDict);
      if (!a) continue;
      const mapArr = (key: string, pairs: boolean) => {
        const arr = a.lookupMaybe(PDFName.of(key), PDFArray);
        if (!arr) return;
        const nums = arr.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : NaN));
        if (nums.some(Number.isNaN)) return;
        a.set(PDFName.of(key), doc.context.obj(nums.map((v, j) => (pairs && j % 2 ? ty(v) : pairs ? tx(v) : v))));
      };
      for (const key of ['Rect', 'QuadPoints', 'Vertices', 'L', 'CL']) mapArr(key, true);
      const ink = a.lookupMaybe(PDFName.of('InkList'), PDFArray);
      if (ink) {
        a.set(PDFName.of('InkList'), doc.context.obj(ink.asArray().map((s) => {
          const arr = doc.context.lookup(s);
          if (!(arr instanceof PDFArray)) return s;
          return arr.asArray().map((v, j) => { const n = v instanceof PDFNumber ? v.asNumber() : 0; return j % 2 ? ty(n) : tx(n); });
        })));
      }
    }
    resized++;
    if (resized % 16 === 0) await yieldToUi();
  }
  if (!resized) throw new Error('No pages were selected to resize.');
  return { bytes: await savePdf(doc), resized };
}

/** Wrap a page's content in `pre … post` (new streams, existing ones untouched). */
function wrapContent(doc: PDFDocument, page: PDFPage, lib: typeof import('pdf-lib'), pre: string, post: string): void {
  const { PDFName, PDFArray } = lib;
  const enc = (s: string) => new TextEncoder().encode(s);
  const a = doc.context.register(doc.context.flateStream(enc(pre)));
  const b = doc.context.register(doc.context.flateStream(enc(post)));
  const cur = page.node.get(PDFName.of('Contents'));
  const curV = cur ? doc.context.lookup(cur) : undefined;
  const items = curV instanceof PDFArray ? curV.asArray() : cur ? [cur] : [];
  page.node.set(PDFName.of('Contents'), doc.context.obj([a, ...items, b]));
}
