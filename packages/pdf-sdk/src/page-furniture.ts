// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Phase 5 — Page furniture: watermark, header/footer, and Bates numbering,
 * implemented via pdf-lib (already in the write-side stack). Each function
 * receives the current document bytes and options and returns new bytes.
 *
 * NOTE: pdf-lib's save() performs a FULL rewrite, not an incremental/append-only
 * update. Existing page content and annotations are preserved, but any
 * pre-existing cryptographic signature is INVALIDATED (its /ByteRange no longer
 * matches the rewritten file). Apply page furniture before signing, not after.
 * (Same caveat applies to redact.ts and merge.ts, which also rewrite via pdf-lib.)
 *
 * pdf-lib is lazy-imported so the ~430 KB chunk only loads when this module is
 * first used (same pattern as redact.ts and sign.ts).
 */

import { textWriter } from './pdf-text.ts';

/** Resolve a header/footer template string. Supports: {page} {pages} {date}. */
function resolveTemplate(tpl: string, pageNum: number, totalPages: number): string {
  const today = new Date();
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return tpl
    .replace(/\{page\}/gi, String(pageNum))
    .replace(/\{pages\}/gi, String(totalPages))
    .replace(/\{date\}/gi, date);
}

export interface WatermarkOptions {
  text: string;
  /** 0–1, default 0.3 */
  opacity?: number;
  /** degrees, default 45 */
  rotation?: number;
  /** Font size in pt, default 60 */
  fontSize?: number;
  /** Hex color, default '#808080' */
  color?: string;
  /** 1-based page indices to stamp; omit for all pages */
  pages?: number[];
}

export interface HeaderFooterOptions {
  header?: { left?: string; center?: string; right?: string };
  footer?: { left?: string; center?: string; right?: string };
  /** Font size in pt, default 10 */
  fontSize?: number;
  /** Distance from page edge in pt, default 36 (0.5") */
  margin?: number;
  /** Skip the first page (e.g. cover page), default false */
  skipFirstPage?: boolean;
}

export interface BatesOptions {
  /** Text prefix before the number, e.g. "CASE-" */
  prefix?: string;
  /** Starting number, 1-based, default 1 */
  startNumber?: number;
  /** Zero-pad width, default 6 */
  digits?: number;
  /** Page corner, default 'bottom-right' */
  position?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  /** Font size in pt, default 10 */
  fontSize?: number;
  /** Distance from page edge in pt, default 36 */
  margin?: number;
  /** 1-based page indices to stamp; omit for all pages */
  pages?: number[];
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  // Tolerate malformed input: strip non-hex chars, expand 3-digit shorthand
  // (#abc → #aabbcc), pad short values, and treat unparseable channels as 0 —
  // never emit NaN (which would silently corrupt the pdf-lib rgb() call).
  let h = hex.replace(/[^0-9a-fA-F]/g, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (h.length < 6) h = h.padEnd(6, '0');
  const channel = (a: number, b: number) => {
    const v = parseInt(h.slice(a, b), 16);
    return Number.isNaN(v) ? 0 : v / 255;
  };
  return { r: channel(0, 2), g: channel(2, 4), b: channel(4, 6) };
}

// pdf-lib's Page type isn't imported (lazy module); use a minimal structural type.
export interface PdfLibPage {
  getMediaBox(): { x: number; y: number; width: number; height: number };
  getRotation(): { angle: number };
}

/**
 * Rotation-aware placement. Furniture is authored in "visual" space — the page
 * as displayed, origin at the visual bottom-left, u→right, v→up — and mapped to
 * pdf-lib's page (unrotated) space so text lands where the user sees the edge and
 * reads upright, even on a `/Rotate`d or origin-shifted page.
 *
 * `vw`/`vh` are the visual (displayed) dimensions. `toPage(u,v)` maps a visual
 * anchor to page-space (x,y). `rot` is the page rotation to add to any text angle
 * (a 0° watermark becomes `rot`; a 45° watermark becomes `rot + 45`).
 */
export function visualPlacer(page: PdfLibPage) {
  const { x: ox, y: oy, width: W, height: H } = page.getMediaBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const swap = rot === 90 || rot === 270;
  const vw = swap ? H : W;
  const vh = swap ? W : H;
  const toPage = (u: number, v: number): { x: number; y: number } => {
    switch (rot) {
      case 90: return { x: ox + (W - v), y: oy + u };
      case 180: return { x: ox + (W - u), y: oy + (H - v) };
      case 270: return { x: ox + v, y: oy + (H - u) };
      default: return { x: ox + u, y: oy + v };
    }
  };
  return { vw, vh, rot, toPage };
}

/** Load for a furniture edit; plain-language errors (never pdf-lib's developer text). */
async function loadForFurniture(src: Uint8Array, what: string) {
  const { PDFDocument } = await import('pdf-lib');
  try {
    return await PDFDocument.load(src);
  } catch (e) {
    if (/encrypt/i.test(String((e as Error)?.message))) {
      throw new Error(`This PDF is password-protected or has restrictions, so ${what} can’t be added. Remove the protection first (All tools → Unlock PDF), then try again.`);
    }
    throw new Error('This file couldn’t be read as a PDF. It may be damaged.');
  }
}

/** Refuse (before changing anything) when some characters can't be drawn. */
function assertDrawable(missing: Set<string>): void {
  if (!missing.size) return;
  const chars = [...missing].slice(0, 6).map((c) => `“${c}”`).join(' ');
  throw new Error(`These characters can’t be drawn with the available fonts: ${chars}. Nothing was changed — remove them or use other text.`);
}

/** Stamp a diagonal text watermark on every (or selected) page. */
export async function addWatermark(src: Uint8Array, opts: WatermarkOptions): Promise<Uint8Array> {
  const { rgb } = await import('pdf-lib');
  const doc = await loadForFurniture(src, 'a watermark');
  const font = await textWriter(doc, [opts.text], { bold: true });
  assertDrawable(font.missing);
  const { r, g, b } = hexToRgb(opts.color ?? '#808080');
  const opacity = opts.opacity ?? 0.3;
  const rotation = opts.rotation ?? 45;
  const fontSize = opts.fontSize ?? 60;
  const pageSet = opts.pages ? new Set(opts.pages.map((n) => n - 1)) : null;

  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    if (pageSet && !pageSet.has(i)) continue;
    const page = pages[i];
    const { vw, vh, rot, toPage } = visualPlacer(page);
    // Shrink to fit: the rotated text must stay inside the page (never clipped).
    const th = (rotation * Math.PI) / 180;
    const c = Math.abs(Math.cos(th)), sn = Math.abs(Math.sin(th));
    const w1 = font.width(opts.text, 1) || 1;
    const fitW = (0.9 * vw - 0.7 * fontSize * sn) / Math.max(1e-6, w1 * c + 0.0001);
    const fitH = (0.9 * vh - 0.7 * fontSize * c) / Math.max(1e-6, w1 * sn + 0.0001);
    const size = Math.max(6, Math.min(fontSize, fitW, fitH));
    const tw = w1 * size;
    // Centre the rotated text block on the page centre (visual space), then map
    // to page space; the angle combines the requested diagonal with /Rotate.
    const cap = size * 0.7;
    const u = vw / 2 - (tw / 2) * Math.cos(th) + (cap / 2) * Math.sin(th);
    const v = vh / 2 - (tw / 2) * Math.sin(th) - (cap / 2) * Math.cos(th);
    const { x, y } = toPage(u, v);
    font.draw(page, opts.text, { x, y, size, color: rgb(r, g, b), opacity, rotateDeg: rot + rotation });
  }

  return doc.save();
}

/** Add header and/or footer text to every page. Supports {page}, {pages}, {date}. */
export async function addHeaderFooter(src: Uint8Array, opts: HeaderFooterOptions): Promise<Uint8Array> {
  const { rgb } = await import('pdf-lib');
  const doc = await loadForFurniture(src, 'a header or footer');
  const fontSize = opts.fontSize ?? 10;
  const margin = opts.margin ?? 36;
  const pages = doc.getPages();
  const total = pages.length;
  const templates = [opts.header, opts.footer].flatMap((b) => (b ? [b.left, b.center, b.right] : [])).filter(Boolean) as string[];
  const font = await textWriter(doc, templates.map((t) => resolveTemplate(t, total, total)));
  assertDrawable(font.missing);

  for (let i = 0; i < pages.length; i++) {
    if (opts.skipFirstPage && i === 0) continue;
    const page = pages[i];
    const { vw, vh, rot, toPage } = visualPlacer(page);
    const pageNum = i + 1;

    // `v` is the vertical position in visual space; `u` is horizontal. drawText
    // gets page-space coords + the page rotation so bands sit at the displayed
    // top/bottom edges and read upright on rotated pages.
    const drawBand = (band: { left?: string; center?: string; right?: string }, v: number) => {
      const put = (text: string, u: number) => {
        const { x, y } = toPage(u, v);
        font.draw(page, text, { x, y, size: fontSize, color: rgb(0, 0, 0), rotateDeg: rot });
      };
      if (band.left) put(resolveTemplate(band.left, pageNum, total), margin);
      if (band.center) {
        const text = resolveTemplate(band.center, pageNum, total);
        put(text, vw / 2 - font.width(text, fontSize) / 2);
      }
      if (band.right) {
        const text = resolveTemplate(band.right, pageNum, total);
        put(text, vw - margin - font.width(text, fontSize));
      }
    };

    if (opts.header) drawBand(opts.header, vh - margin);
    if (opts.footer) drawBand(opts.footer, margin - fontSize);
  }

  return doc.save();
}

/** Stamp sequential Bates numbers on every (or selected) page. */
export async function addBatesNumbers(src: Uint8Array, opts: BatesOptions): Promise<Uint8Array> {
  const { rgb } = await import('pdf-lib');
  const doc = await loadForFurniture(src, 'Bates numbers');
  const fontSize = opts.fontSize ?? 10;
  const margin = opts.margin ?? 36;
  const digits = opts.digits ?? 6;
  const prefix = opts.prefix ?? '';
  const font = await textWriter(doc, [prefix + '0123456789']);
  assertDrawable(font.missing);
  const start = opts.startNumber ?? 1;
  const position = opts.position ?? 'bottom-right';
  const pageSet = opts.pages ? new Set(opts.pages.map((n) => n - 1)) : null;

  const pages = doc.getPages();
  let counter = start;

  for (let i = 0; i < pages.length; i++) {
    // Skip unselected pages WITHOUT advancing the counter, so stamped pages get
    // sequential numbers (start..start+N-1) rather than numbers with gaps.
    if (pageSet && !pageSet.has(i)) continue;
    const page = pages[i];
    const { vw, vh, rot, toPage } = visualPlacer(page);
    const label = `${prefix}${String(counter).padStart(digits, '0')}`;
    const tw = font.width(label, fontSize);

    const isTop = position.startsWith('top');
    const isRight = position.endsWith('right');
    // Corner position in visual space, mapped to page space so the stamp lands
    // at the displayed corner and reads upright on rotated pages.
    const u = isRight ? vw - margin - tw : margin;
    const v = isTop ? vh - margin : margin - fontSize;
    const { x, y } = toPage(u, v);

    font.draw(page, label, { x, y, size: fontSize, color: rgb(0, 0, 0), rotateDeg: rot });
    counter++;
  }

  return doc.save();
}

// ─── Page numbers (iLovePDF-parity options) ──────────────────────────────────

export type NumberPosition =
  | 'top-left' | 'top-center' | 'top-right'
  | 'middle-left' | 'middle-center' | 'middle-right'
  | 'bottom-left' | 'bottom-center' | 'bottom-right';

export const NUMBER_POSITIONS: NumberPosition[] = [
  'top-left', 'top-center', 'top-right',
  'middle-left', 'middle-center', 'middle-right',
  'bottom-left', 'bottom-center', 'bottom-right',
];

export interface PageNumberOptions {
  /** 3×3 grid cell, default 'bottom-center'. */
  position?: NumberPosition;
  /** Distance from the page edge in pt, default 28 (≈10 mm). */
  margin?: number;
  /** Facing pages (book layout): left/right positions mirror on even pages. */
  facing?: boolean;
  /** Number printed on the first numbered page, default 1. */
  firstNumber?: number;
  /** Leave the first N pages unnumbered (e.g. a cover), default 0. */
  skipFirst?: number;
  /** 1-based pages to number; omit for all. Intersected with `skipFirst`. */
  pages?: number[];
  /** Text format: `{n}` = this number, `{p}` = the last number. Default '{n}'. */
  format?: string;
  /** Font size in pt, default 11. */
  fontSize?: number;
  /** Hex colour, default '#000000'. */
  color?: string;
  /** Standard-14 face (pdf-lib StandardFonts value), default Helvetica. */
  standardFont?: string;
  /** TrueType bytes of a bundled face; wins over `standardFont`. */
  fontBytes?: Uint8Array;
}

export interface PageNumberStamp {
  /** 0-based page index. */
  pageIndex: number;
  text: string;
  /** Baseline-left anchor in visual space (pt, origin bottom-left). */
  u: number;
  v: number;
  /** Text width in pt (for previews). */
  width: number;
}

/** `{n}`/`{p}` (+ `{page}`/`{pages}` aliases) → text. */
export function formatPageNumber(format: string, n: number, last: number): string {
  return (format || '{n}')
    .replace(/\{(n|page)\}/gi, String(n))
    .replace(/\{(p|pages|total)\}/gi, String(last));
}

/**
 * Pure: which pages get which number, and where (visual space). `sizes` are the
 * displayed page sizes; `measure(text, size)` is the font's advance width.
 */
export function planPageNumbers(
  sizes: { vw: number; vh: number }[],
  opts: PageNumberOptions,
  measure: (text: string, size: number) => number,
): PageNumberStamp[] {
  const size = Math.max(4, opts.fontSize ?? 11);
  const margin = Math.max(0, opts.margin ?? 28);
  const first = Math.trunc(opts.firstNumber ?? 1);
  const skip = Math.max(0, Math.trunc(opts.skipFirst ?? 0));
  const pick = opts.pages ? new Set(opts.pages) : null;
  const numbered: number[] = [];
  for (let i = 0; i < sizes.length; i++) {
    const n1 = i + 1;
    if (n1 <= skip) continue;
    if (pick && !pick.has(n1)) continue;
    numbered.push(i);
  }
  const last = first + numbered.length - 1;
  const [row, col0] = (opts.position ?? 'bottom-center').split('-') as ['top' | 'middle' | 'bottom', 'left' | 'center' | 'right'];
  const cap = size * 0.72;
  return numbered.map((i, k) => {
    const { vw, vh } = sizes[i]!;
    const text = formatPageNumber(opts.format ?? '{n}', first + k, last);
    const width = measure(text, size);
    // Facing pages: even physical pages are left-hand pages → mirror horizontally.
    const col = opts.facing && (i + 1) % 2 === 0 ? (col0 === 'left' ? 'right' : col0 === 'right' ? 'left' : col0) : col0;
    const u = col === 'left' ? margin : col === 'right' ? vw - margin - width : (vw - width) / 2;
    const v = row === 'top' ? vh - margin - cap : row === 'bottom' ? margin : (vh - cap) / 2;
    return { pageIndex: i, text, u, v, width };
  });
}

/** Stamp page numbers. Returns the bytes + how many pages were numbered. */
export async function addPageNumbers(src: Uint8Array, opts: PageNumberOptions): Promise<{ bytes: Uint8Array; numbered: number; missing: string[] }> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  let doc: Awaited<ReturnType<typeof PDFDocument.load>>;
  try {
    doc = await PDFDocument.load(src, { updateMetadata: false });
  } catch (e) {
    if (/encrypt/i.test(String((e as Error)?.message))) throw new Error('This PDF is password-protected, so page numbers can’t be added. Remove the protection first.');
    throw new Error('This file couldn’t be read as a PDF. It may be damaged.');
  }
  const pages = doc.getPages();
  const size = Math.max(4, opts.fontSize ?? 11);
  // Place within the VISIBLE area (CropBox), as readers display it.
  const placer = (p: (typeof pages)[number]) => visualPlacer({ getMediaBox: () => p.getCropBox(), getRotation: () => p.getRotation() });
  const sizes = pages.map((p) => { const { vw, vh } = placer(p); return { vw, vh }; });
  // Every string that will be drawn (so fallback fonts are fetched once, up front).
  const probe = planPageNumbers(sizes, opts, (t) => t.length * size * 0.5);
  if (!probe.length) throw new Error('No pages match these settings, so nothing would be numbered. Check “skip first pages” and the page range.');
  const font = await textWriter(doc, probe.map((s) => s.text), { standardFont: opts.standardFont, fontBytes: opts.fontBytes });
  const { r, g, b } = hexToRgb(opts.color ?? '#000000');
  const plan = planPageNumbers(sizes, opts, (t, s) => font.width(t, s));
  for (const s of plan) {
    const page = pages[s.pageIndex]!;
    const { rot, toPage } = placer(page);
    const { x, y } = toPage(s.u, s.v);
    font.draw(page, s.text, { x, y, size, color: rgb(r, g, b), rotateDeg: rot });
  }
  return { bytes: await doc.save(), numbered: plan.length, missing: [...font.missing] };
}
