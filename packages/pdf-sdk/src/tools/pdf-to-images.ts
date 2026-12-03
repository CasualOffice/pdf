// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * PDF → Images (iLovePDF "PDF to JPG"). Two modes:
 *  - **pages**: render each selected page with the SAME PDFium engine the viewer
 *    uses (fidelity = what the user sees), at 150 or 300 DPI, encode JPG/PNG.
 *  - **extract**: pull the original image streams out of the file — JPEGs are
 *    passed through byte-for-byte (no re-encode); Flate images are decoded and
 *    written as PNG; formats we can't decode are counted and reported.
 *
 * Memory is bounded: one page is rendered + encoded at a time, then released;
 * many outputs go into a STORE zip of Blob parts. Cancel via `signal`.
 *
 * The pure helpers (range parsing, sizing, estimates, predictor/colour decode)
 * have no browser dependency and are unit-tested; the PDFium renderer is
 * lazy-imported so this module loads in Node.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, type PDFObject } from 'pdf-lib';
import { ZipStoreWriter } from './zip-store.ts';

export type ImageFormat = 'jpg' | 'png';
export type ImageQuality = 'normal' | 'high';

export const QUALITY: Record<ImageQuality, { dpi: number; jpeg: number; label: string }> = {
  normal: { dpi: 150, jpeg: 0.85, label: 'Normal' },
  high: { dpi: 300, jpeg: 0.92, label: 'High' },
};

/** Browser canvases fail (silently, as a blank or a throw) past ~16k px a side
 *  or ~268 MP; stay well inside that. */
export const MAX_SIDE_PX = 14000;
export const MAX_PIXELS = 40_000_000;

// ── Pure helpers ─────────────────────────────────────────────────────────────

/**
 * Parse a page range like `1-3, 5, 8-` (1-based, open-ended allowed) into sorted,
 * unique 0-based indices. Empty input = all pages.
 */
export function parsePageRange(input: string, pageCount: number): { pages: number[] } | { error: string } {
  const s = input.trim();
  if (pageCount < 1) return { error: 'This document has no pages.' };
  if (!s) return { pages: Array.from({ length: pageCount }, (_, i) => i) };
  const set = new Set<number>();
  for (const raw of s.split(/[,;]+/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\d*)\s*[-–]\s*(\d*)$/.exec(part);
    let a: number;
    let b: number;
    if (m) {
      if (!m[1] && !m[2]) return { error: `“${part}” isn’t a page range.` };
      a = m[1] ? Number(m[1]) : 1;
      b = m[2] ? Number(m[2]) : pageCount;
    } else if (/^\d+$/.test(part)) {
      a = b = Number(part);
    } else {
      return { error: `“${part}” isn’t a page number. Use numbers like 1-3, 5.` };
    }
    if (a < 1 || b < 1) return { error: 'Pages start at 1.' };
    if (a > pageCount || b > pageCount) return { error: `This document has ${pageCount} page${pageCount === 1 ? '' : 's'}; “${part}” is out of range.` };
    if (a > b) [a, b] = [b, a];
    for (let i = a; i <= b; i++) set.add(i - 1);
  }
  if (!set.size) return { error: 'Enter at least one page.' };
  return { pages: [...set].sort((x, y) => x - y) };
}

/** Pixel size for a page of `wPt × hPt` points at `dpi`, clamped to canvas-safe
 *  limits (aspect kept). `clamped` tells the UI the requested DPI was reduced. */
export function renderSize(wPt: number, hPt: number, dpi: number, maxSide = MAX_SIDE_PX, maxPixels = MAX_PIXELS): { width: number; height: number; dpi: number; clamped: boolean } {
  let scale = dpi / 72;
  const w0 = Math.max(1e-6, wPt) * scale;
  const h0 = Math.max(1e-6, hPt) * scale;
  let f = 1;
  if (Math.max(w0, h0) > maxSide) f = Math.min(f, maxSide / Math.max(w0, h0));
  if (w0 * h0 * f * f > maxPixels) f = Math.min(f, Math.sqrt(maxPixels / (w0 * h0)));
  scale *= f;
  return {
    width: Math.max(1, Math.round(wPt * scale)),
    height: Math.max(1, Math.round(hPt * scale)),
    dpi: Math.round(scale * 72),
    clamped: f < 1,
  };
}

/** Typical encoded bytes per pixel for document pages (text on white). Rough
 *  by design — used only to warn before a huge export. */
const BYTES_PER_PIXEL: Record<ImageFormat, number> = { jpg: 0.25, png: 0.6 };

export function estimateOutputBytes(pagePixelCounts: number[], format: ImageFormat): number {
  return Math.round(pagePixelCounts.reduce((a, n) => a + n, 0) * BYTES_PER_PIXEL[format]);
}

/** Size above which the UI warns before starting. */
export const HUGE_OUTPUT_BYTES = 250 * 1024 * 1024;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** `report-page-03.png` — zero-padded to the document's page-count width so the
 *  files sort correctly. */
export function pageImageName(base: string, pageNumber: number, pageCount: number, ext: string): string {
  const width = String(Math.max(pageCount, 1)).length;
  return `${base}-page-${String(pageNumber).padStart(width, '0')}.${ext}`;
}

/** Undo PNG row predictors (PDF /Predictor ≥ 10): each row starts with a filter
 *  byte. Returns the raw samples (rows without the filter byte). */
export function pngUnpredict(data: Uint8Array, colors: number, bpc: number, columns: number): Uint8Array {
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * columns) / 8);
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const ft = data[r * (rowLen + 1)];
    const src = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1));
    const cur = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prev[i];
      const ul = i >= bpp ? prev[i - bpp] : 0;
      let v = src[i];
      switch (ft) {
        case 1: v += left; break;
        case 2: v += up; break;
        case 3: v += (left + up) >> 1; break;
        case 4: {
          const p = left + up - ul;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - ul);
          v += pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
          break;
        }
        default: break; // 0 = None
      }
      cur[i] = v & 0xff;
    }
    prev = cur;
  }
  return out;
}

export type ColorSpec =
  | { kind: 'gray' | 'rgb' | 'cmyk' }
  | { kind: 'indexed'; base: 'gray' | 'rgb' | 'cmyk'; hival: number; lookup: Uint8Array };

const COMPONENTS = { gray: 1, rgb: 3, cmyk: 4 } as const;

/** Read sample `i` (0-based within a row stream) of `bpc` bits. */
function sampleAt(row: Uint8Array, i: number, bpc: number): number {
  if (bpc === 8) return row[i];
  if (bpc === 16) return row[i * 2];
  const bit = i * bpc;
  const byte = row[bit >> 3];
  const shift = 8 - bpc - (bit & 7);
  return (byte >> shift) & ((1 << bpc) - 1);
}

/** Decoded samples → RGBA. Returns null for layouts we don't support. */
export function samplesToRgba(samples: Uint8Array, width: number, height: number, cs: ColorSpec, bpc: number, decodeInvert = false): Uint8ClampedArray | null {
  if (![1, 2, 4, 8, 16].includes(bpc)) return null;
  const comps = cs.kind === 'indexed' ? 1 : COMPONENTS[cs.kind];
  if (cs.kind !== 'indexed' && cs.kind !== 'gray' && bpc !== 8) return null;
  const rowLen = Math.ceil((comps * bpc * width) / 8);
  if (samples.length < rowLen * height) return null;
  const out = new Uint8ClampedArray(width * height * 4);
  const max = (1 << Math.min(bpc, 8)) - 1;
  const toRgb = (base: 'gray' | 'rgb' | 'cmyk', v: ArrayLike<number>, o: number, di: number) => {
    if (base === 'gray') { out[di] = out[di + 1] = out[di + 2] = v[o]; }
    else if (base === 'rgb') { out[di] = v[o]; out[di + 1] = v[o + 1]; out[di + 2] = v[o + 2]; }
    else {
      const k = v[o + 3] / 255;
      out[di] = 255 * (1 - v[o] / 255) * (1 - k);
      out[di + 1] = 255 * (1 - v[o + 1] / 255) * (1 - k);
      out[di + 2] = 255 * (1 - v[o + 2] / 255) * (1 - k);
    }
  };
  for (let y = 0; y < height; y++) {
    const row = samples.subarray(y * rowLen, (y + 1) * rowLen);
    for (let x = 0; x < width; x++) {
      const di = (y * width + x) * 4;
      out[di + 3] = 255;
      if (cs.kind === 'indexed') {
        const idx = Math.min(sampleAt(row, x, bpc), cs.hival);
        const n = COMPONENTS[cs.base];
        toRgb(cs.base, cs.lookup, idx * n, di);
      } else if (cs.kind === 'gray') {
        let v = (sampleAt(row, x, bpc) * 255) / (bpc === 16 ? 255 : max);
        if (decodeInvert) v = 255 - v;
        out[di] = out[di + 1] = out[di + 2] = v;
      } else {
        toRgb(cs.kind, row, x * comps, di);
      }
    }
  }
  return out;
}

// ── Browser side ─────────────────────────────────────────────────────────────

export interface ToolProgress { done: number; total: number; label?: string }
export interface RunOptions { signal?: AbortSignal; onProgress?(p: ToolProgress): void }

export interface ImagesResult {
  /** Single image, or a STORE zip when there are several. */
  blob: Blob;
  fileName: string;
  count: number;
  /** Pages whose DPI was reduced to stay inside canvas limits (1-based). */
  clampedPages: number[];
  /** Extract mode: images that couldn't be decoded (unsupported filters). */
  skipped: number;
}

function abortError(): Error {
  const e = new Error('Cancelled.');
  e.name = 'AbortError';
  return e;
}
const checkAbort = (signal?: AbortSignal) => { if (signal?.aborted) throw abortError(); };
const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

async function encodeRgba(rgba: Uint8ClampedArray, width: number, height: number, format: ImageFormat, jpegQuality: number): Promise<Blob> {
  const type = format === 'png' ? 'image/png' : 'image/jpeg';
  const img = new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height);
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(width, height);
    const g = c.getContext('2d');
    if (!g) throw new Error('Not enough memory to encode this image.');
    g.putImageData(img, 0, 0);
    return c.convertToBlob({ type, quality: jpegQuality });
  }
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d');
  if (!g) throw new Error('Not enough memory to encode this image.');
  g.putImageData(img, 0, 0);
  return new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the image.'))), type, jpegQuality));
}

/** Displayed size (points) of every page — measured once, for size estimates. */
export async function measurePages(bytes: Uint8Array): Promise<{ width: number; height: number }[]> {
  const { openRenderDoc } = await import('../textedit-pdfium');
  const doc = await openRenderDoc(bytes);
  try {
    return Array.from({ length: doc.pageCount }, (_, i) => doc.pageSize(i));
  } finally {
    doc.close();
  }
}

/** Render pages to JPG/PNG, one at a time. */
export async function renderPagesToImages(
  bytes: Uint8Array,
  opts: { pages: number[]; format: ImageFormat; quality: ImageQuality; baseName: string; each?: (fileName: string, blob: Blob, pageNumber: number) => void | Promise<void> },
  run: RunOptions = {},
): Promise<ImagesResult> {
  const { signal, onProgress } = run;
  const { openRenderDoc } = await import('../textedit-pdfium');
  checkAbort(signal);
  const doc = await openRenderDoc(bytes);
  const q = QUALITY[opts.quality];
  const ext = opts.format;
  const clampedPages: number[] = [];
  // `each` (batch): hand every page image to the caller instead of zipping.
  const zip = opts.pages.length > 1 && !opts.each ? new ZipStoreWriter() : null;
  let single: Blob | null = null;
  try {
    for (let k = 0; k < opts.pages.length; k++) {
      checkAbort(signal);
      const i = opts.pages[k];
      onProgress?.({ done: k, total: opts.pages.length, label: `Page ${i + 1}` });
      await yieldToUi();
      const s = doc.pageSize(i);
      const size = renderSize(s.width, s.height, q.dpi);
      if (size.clamped) clampedPages.push(i + 1);
      // Scoped so the page's RGBA buffer is collectable before the next page.
      const blob = await (async () => {
        const { rgba, width, height } = doc.renderPage(i, size.width, size.height);
        return encodeRgba(rgba, width, height, opts.format, q.jpeg);
      })();
      if (opts.each) await opts.each(pageImageName(opts.baseName, i + 1, doc.pageCount, ext), blob, i + 1);
      else if (zip) zip.add(pageImageName(opts.baseName, i + 1, doc.pageCount, ext), new Uint8Array(await blob.arrayBuffer()));
      else single = blob;
    }
    onProgress?.({ done: opts.pages.length, total: opts.pages.length });
  } finally {
    doc.close();
  }
  checkAbort(signal);
  if (zip) return { blob: zip.finish(), fileName: `${opts.baseName}-images.zip`, count: opts.pages.length, clampedPages, skipped: 0 };
  if (opts.each) return { blob: new Blob([]), fileName: '', count: opts.pages.length, clampedPages, skipped: 0 };
  return { blob: single!, fileName: pageImageName(opts.baseName, opts.pages[0] + 1, doc.pageCount, ext), count: 1, clampedPages, skipped: 0 };
}

// ── Extract embedded images ──────────────────────────────────────────────────

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([data.slice().buffer]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function filterNames(dict: PDFDict): string[] {
  const f = dict.lookup(PDFName.of('Filter'));
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) return f.asArray().map((x) => (dict.context.lookup(x) as PDFName).decodeText?.() ?? '');
  return [];
}

function stringBytes(o: PDFObject | undefined): Uint8Array | null {
  if (o instanceof PDFString || o instanceof PDFHexString) return o.asBytes();
  return null;
}

async function resolveColorSpace(o: PDFObject | undefined, dict: PDFDict): Promise<ColorSpec | null> {
  const ctx = dict.context;
  const v = o instanceof PDFRef ? ctx.lookup(o) : o;
  if (v instanceof PDFName) {
    const n = v.decodeText();
    if (n === 'DeviceGray' || n === 'G' || n === 'CalGray') return { kind: 'gray' };
    if (n === 'DeviceRGB' || n === 'RGB' || n === 'CalRGB') return { kind: 'rgb' };
    if (n === 'DeviceCMYK' || n === 'CMYK') return { kind: 'cmyk' };
    return null;
  }
  if (v instanceof PDFArray && v.size() > 0) {
    const head = ctx.lookup(v.get(0));
    const name = head instanceof PDFName ? head.decodeText() : '';
    if (name === 'CalGray') return { kind: 'gray' };
    if (name === 'CalRGB') return { kind: 'rgb' };
    if (name === 'ICCBased') {
      const s = ctx.lookup(v.get(1));
      const n = s instanceof PDFRawStream ? s.dict.lookup(PDFName.of('N')) : undefined;
      const N = n instanceof PDFNumber ? n.asNumber() : 3;
      return N === 1 ? { kind: 'gray' } : N === 4 ? { kind: 'cmyk' } : { kind: 'rgb' };
    }
    if (name === 'Indexed' || name === 'I') {
      const base = await resolveColorSpace(v.get(1), dict);
      const hv = ctx.lookup(v.get(2));
      const hival = hv instanceof PDFNumber ? hv.asNumber() : 255;
      const lk = ctx.lookup(v.get(3));
      let lookup = stringBytes(lk);
      if (!lookup && lk instanceof PDFRawStream) {
        const fl = filterNames(lk.dict);
        lookup = fl.length === 0 ? lk.contents : fl.length === 1 && fl[0] === 'FlateDecode' ? await inflate(lk.contents) : null;
      }
      if (!base || base.kind === 'indexed' || !lookup) return null;
      return { kind: 'indexed', base: base.kind, hival, lookup };
    }
  }
  return null;
}

function num(dict: PDFDict, key: string, fallback: number): number {
  const v = dict.lookup(PDFName.of(key));
  return v instanceof PDFNumber ? v.asNumber() : fallback;
}

/** Decode a Flate (or unfiltered) image stream to raw samples. */
async function decodeFlateSamples(stream: PDFRawStream, filters: string[]): Promise<Uint8Array | null> {
  let data = stream.contents;
  if (filters.length === 1 && (filters[0] === 'FlateDecode' || filters[0] === 'Fl')) data = await inflate(data);
  else if (filters.length) return null;
  let parms = stream.dict.lookup(PDFName.of('DecodeParms'));
  if (parms instanceof PDFArray) parms = stream.dict.context.lookup(parms.get(0));
  if (parms instanceof PDFDict) {
    const predictor = num(parms, 'Predictor', 1);
    if (predictor >= 10) data = pngUnpredict(data, num(parms, 'Colors', 1), num(parms, 'BitsPerComponent', 8), num(parms, 'Columns', 1));
    else if (predictor !== 1) return null; // TIFF predictor 2 — rare; skip
  }
  return data;
}

type Extracted = { ext: 'jpg' | 'jp2' | 'png'; data: Uint8Array | Blob } | null;

async function extractOne(stream: PDFRawStream): Promise<Extracted> {
  const d = stream.dict;
  const filters = filterNames(d);
  const last = filters[filters.length - 1];
  if (filters.length === 1 && (last === 'DCTDecode' || last === 'DCT')) return { ext: 'jpg', data: stream.contents };
  if (filters.length === 1 && last === 'JPXDecode') return { ext: 'jp2', data: stream.contents };
  const isMask = d.lookup(PDFName.of('ImageMask'));
  const w = num(d, 'Width', 0);
  const h = num(d, 'Height', 0);
  if (!w || !h || w * h > MAX_PIXELS) return null;
  const samples = await decodeFlateSamples(stream, filters);
  if (!samples) return null;
  const stencil = !!isMask && String(isMask) === 'true';
  // Stencil masks are 1-bit; sample 0 = painted (black) by default, which is
  // exactly gray 0 = black. A /Decode [1 0] flips either kind.
  const bpc = stencil ? 1 : num(d, 'BitsPerComponent', 8);
  const cs: ColorSpec | null = stencil ? { kind: 'gray' } : await resolveColorSpace(d.get(PDFName.of('ColorSpace')), d);
  const dec = d.lookup(PDFName.of('Decode'));
  const decFirst = dec instanceof PDFArray ? dec.lookup(0) : undefined;
  const invert = cs?.kind === 'gray' && decFirst instanceof PDFNumber && decFirst.asNumber() === 1;
  if (!cs) return null;
  const rgba = samplesToRgba(samples, w, h, cs, bpc, invert);
  if (!rgba) return null;
  // Soft mask → alpha (same size, 8-bit gray only).
  const sm = d.lookup(PDFName.of('SMask'));
  if (sm instanceof PDFRawStream && num(sm.dict, 'Width', 0) === w && num(sm.dict, 'Height', 0) === h && num(sm.dict, 'BitsPerComponent', 8) === 8) {
    const a = await decodeFlateSamples(sm, filterNames(sm.dict)).catch(() => null);
    if (a && a.length >= w * h) for (let i = 0; i < w * h; i++) rgba[i * 4 + 3] = a[i];
  }
  return { ext: 'png', data: await encodeRgba(rgba, w, h, 'png', 1) };
}

/** Collect image XObjects drawn on a page (descending into Form XObjects),
 *  in resource order, de-duplicated document-wide by object reference. */
function collectPageImages(res: PDFDict | undefined, seen: Set<string>, forms: Set<string>, out: PDFRawStream[]): void {
  if (!res) return;
  const ctx = res.context;
  const xo = res.lookup(PDFName.of('XObject'));
  if (!(xo instanceof PDFDict)) return;
  for (const [, val] of xo.entries()) {
    const key = val instanceof PDFRef ? val.toString() : null;
    const obj = ctx.lookup(val);
    if (!(obj instanceof PDFRawStream)) continue;
    const sub = obj.dict.lookup(PDFName.of('Subtype'));
    const st = sub instanceof PDFName ? sub.decodeText() : '';
    if (st === 'Image') {
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.push(obj);
    } else if (st === 'Form') {
      if (key && forms.has(key)) continue;
      if (key) forms.add(key);
      const r = obj.dict.lookup(PDFName.of('Resources'));
      collectPageImages(r instanceof PDFDict ? r : undefined, seen, forms, out);
    }
  }
}

/** Extract the original embedded images from the selected pages. */
export async function extractEmbeddedImages(
  bytes: Uint8Array,
  opts: { pages: number[]; baseName: string },
  run: RunOptions = {},
): Promise<ImagesResult> {
  const { signal, onProgress } = run;
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw new Error('Could not read this PDF’s structure. Try “Pages as images” instead.');
  }
  if (doc.isEncrypted) throw new Error('This PDF is encrypted, so its images can’t be extracted directly. Use “Pages as images” instead.');
  const pages = doc.getPages();
  const seen = new Set<string>();
  const forms = new Set<string>();
  const zip = new ZipStoreWriter();
  let skipped = 0;
  let first: { blob: Blob; name: string } | null = null;
  let count = 0;
  for (let k = 0; k < opts.pages.length; k++) {
    checkAbort(signal);
    const i = opts.pages[k];
    onProgress?.({ done: k, total: opts.pages.length, label: `Page ${i + 1}` });
    await yieldToUi();
    const found: PDFRawStream[] = [];
    collectPageImages(pages[i]?.node.Resources(), seen, forms, found);
    let n = 0;
    for (const s of found) {
      checkAbort(signal);
      let r: Extracted = null;
      try { r = await extractOne(s); } catch { r = null; }
      if (!r) { skipped++; continue; }
      n++;
      count++;
      const name = `${opts.baseName}-p${String(i + 1).padStart(String(pages.length).length, '0')}-${n}.${r.ext}`;
      const data = r.data instanceof Blob ? new Uint8Array(await r.data.arrayBuffer()) : r.data;
      if (!first) first = { blob: new Blob([data.slice().buffer], { type: r.ext === 'png' ? 'image/png' : r.ext === 'jpg' ? 'image/jpeg' : 'image/jp2' }), name };
      zip.add(name, data);
    }
  }
  onProgress?.({ done: opts.pages.length, total: opts.pages.length });
  checkAbort(signal);
  if (count === 0) {
    throw new Error(skipped
      ? `Found ${skipped} image${skipped === 1 ? '' : 's'}, but in formats that can’t be extracted directly. Use “Pages as images” instead.`
      : 'No embedded images were found on the selected pages.');
  }
  if (count === 1 && first) return { blob: first.blob, fileName: first.name, count, clampedPages: [], skipped };
  return { blob: zip.finish(), fileName: `${opts.baseName}-images.zip`, count, clampedPages: [], skipped };
}
