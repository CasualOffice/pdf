// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Images → PDF (iLovePDF "JPG to PDF"). JPEG and PNG are embedded as-is (pdf-lib
 * `embedJpg` / `embedPng` — no re-encode, no quality loss); anything else the
 * browser can decode (WebP, GIF, BMP, AVIF…) goes through a canvas first. Phone
 * photos carry their rotation in EXIF, which PDF ignores, so a JPEG with an EXIF
 * orientation is re-encoded upright (the browser applies EXIF when decoding).
 *
 * Page layout options mirror iLovePDF: page size Fit / A4 / US Letter,
 * orientation Portrait / Landscape / Auto, margin None / Small / Big. The layout
 * + rotation maths is pure and unit-tested.
 */
import { PDFDocument, degrees, type PDFImage } from 'pdf-lib';
import { ZipStoreWriter } from './zip-store.ts';

/** `auto` (Scan to PDF): the page takes the image's own proportions, long side = A4's long side. */
export type PageSizeOption = 'fit' | 'auto' | 'a4' | 'letter';
export type OrientationOption = 'portrait' | 'landscape' | 'auto';
export type MarginOption = 'none' | 'small' | 'big';
export type Rotation = 0 | 90 | 180 | 270;

export interface LayoutOptions { pageSize: PageSizeOption; orientation: OrientationOption; margin: MarginOption }

/** Portrait sizes in PDF points. */
export const PAGE_SIZES: Record<Exclude<PageSizeOption, 'fit' | 'auto'>, [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};
/** Margins in points: small ≈ 0.25 in (6 mm), big ≈ 0.5 in (13 mm). */
export const MARGINS: Record<MarginOption, number> = { none: 0, small: 18, big: 36 };
/** CSS pixel → point (96 dpi), the size a browser shows an image at 100 %. */
export const PX_TO_PT = 0.75;
/** PDF's maximum page dimension (ISO 32000 Annex C: 14 400 units). */
export const MAX_PAGE_PT = 14400;

export interface Box { x: number; y: number; width: number; height: number }

/** Displayed (post-rotation) image size. */
export function rotatedSize(width: number, height: number, rotation: Rotation): { width: number; height: number } {
  return rotation % 180 ? { width: height, height: width } : { width, height };
}

/**
 * Page size + where the image goes, for an image of `imgW × imgH` px as DISPLAYED
 * (i.e. already swapped for a 90/270 rotation). The image is scaled to fit
 * ("contain") inside the margins and centred.
 */
export function layoutImage(imgW: number, imgH: number, opts: LayoutOptions): { pageWidth: number; pageHeight: number; box: Box } {
  const m = MARGINS[opts.margin];
  const iw = Math.max(1, imgW);
  const ih = Math.max(1, imgH);
  if (opts.pageSize === 'fit') {
    let w = iw * PX_TO_PT;
    let h = ih * PX_TO_PT;
    const limit = MAX_PAGE_PT - 2 * m;
    const f = Math.min(1, limit / Math.max(w, h));
    w *= f;
    h *= f;
    return { pageWidth: w + 2 * m, pageHeight: h + 2 * m, box: { x: m, y: m, width: w, height: h } };
  }
  if (opts.pageSize === 'auto') {
    const long = PAGE_SIZES.a4[1] - 2 * m;
    const k = long / Math.max(iw, ih);
    const w = iw * k;
    const h = ih * k;
    return { pageWidth: w + 2 * m, pageHeight: h + 2 * m, box: { x: m, y: m, width: w, height: h } };
  }
  const [pw, ph] = PAGE_SIZES[opts.pageSize];
  const landscape = opts.orientation === 'landscape' || (opts.orientation === 'auto' && iw > ih);
  const pageWidth = landscape ? ph : pw;
  const pageHeight = landscape ? pw : ph;
  const cw = Math.max(1, pageWidth - 2 * m);
  const ch = Math.max(1, pageHeight - 2 * m);
  const s = Math.min(cw / iw, ch / ih);
  const width = iw * s;
  const height = ih * s;
  return { pageWidth, pageHeight, box: { x: (pageWidth - width) / 2, y: (pageHeight - height) / 2, width, height } };
}

/**
 * pdf-lib `drawImage` parameters that make an image rotated CLOCKWISE by
 * `rotation` exactly fill `box`. pdf-lib rotates counter-clockwise about the
 * image's bottom-left corner, so we rotate by −rotation and shift the anchor.
 * `width`/`height` are the UNROTATED drawn dimensions.
 */
export function rotatedDrawParams(rotation: Rotation, box: Box): { x: number; y: number; width: number; height: number; rotate: number } {
  switch (rotation) {
    case 90: return { x: box.x, y: box.y + box.height, width: box.height, height: box.width, rotate: -90 };
    case 180: return { x: box.x + box.width, y: box.y + box.height, width: box.width, height: box.height, rotate: -180 };
    case 270: return { x: box.x + box.width, y: box.y, width: box.height, height: box.width, rotate: -270 };
    default: return { x: box.x, y: box.y, width: box.width, height: box.height, rotate: 0 };
  }
}

export type SniffedType = 'jpg' | 'png' | 'heic' | 'other';

export function sniffImage(b: Uint8Array): SniffedType {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 12 && String.fromCharCode(...b.subarray(4, 8)) === 'ftyp') {
    const brand = String.fromCharCode(...b.subarray(8, 12));
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'heic';
  }
  return 'other';
}

/** JPEG frame size + EXIF orientation (1 when absent). Null if not parseable. */
export function jpegInfo(b: Uint8Array): { width: number; height: number; orientation: number } | null {
  if (sniffImage(b) !== 'jpg') return null;
  let orientation = 1;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    const seg = i + 4;
    if (marker === 0xe1 && b[seg] === 0x45 && b[seg + 1] === 0x78 && b[seg + 2] === 0x69 && b[seg + 3] === 0x66) {
      orientation = exifOrientation(b, seg + 6, seg + len - 2) ?? orientation;
    }
    // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (b[seg + 1] << 8) | b[seg + 2];
      const width = (b[seg + 3] << 8) | b[seg + 4];
      return width && height ? { width, height, orientation } : null;
    }
    if (marker === 0xda) return null; // reached scan data without a frame header
    i += 2 + len;
  }
  return null;
}

function exifOrientation(b: Uint8Array, tiff: number, end: number): number | null {
  if (tiff + 8 > end) return null;
  const le = b[tiff] === 0x49;
  const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 2 ** 24 : b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return null;
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > end) return null;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** PNG IHDR size. */
export function pngInfo(b: Uint8Array): { width: number; height: number } | null {
  if (sniffImage(b) !== 'png' || b.length < 24) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

// ── Browser side ─────────────────────────────────────────────────────────────

export interface PreparedImage {
  name: string;
  /** How the bytes embed: JPEG → DCT passthrough, PNG → Flate. */
  kind: 'jpg' | 'png';
  bytes: Uint8Array;
  /** Natural size as displayed (EXIF applied). */
  width: number;
  height: number;
  /** True when the browser had to decode + re-encode (WebP, EXIF-rotated JPEG…). */
  converted: boolean;
}

export class ImageReadError extends Error {}

async function canvasReencode(blob: Blob): Promise<{ kind: 'jpg' | 'png'; bytes: Uint8Array; width: number; height: number }> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob); // applies EXIF orientation by default
  } catch {
    throw new ImageReadError('This image can’t be read by your browser.');
  }
  try {
    const { width, height } = bmp;
    if (width * height > 60_000_000) throw new ImageReadError('This image is too large (over 60 megapixels).');
    const c = new OffscreenCanvas(width, height);
    const g = c.getContext('2d');
    if (!g) throw new ImageReadError('Not enough memory to convert this image.');
    g.drawImage(bmp, 0, 0);
    // Opaque → JPEG (photos stay small); any transparency → PNG (keeps it).
    const px = g.getImageData(0, 0, width, height).data;
    let opaque = true;
    for (let i = 3; i < px.length; i += 4) if (px[i] < 255) { opaque = false; break; }
    const kind = opaque ? 'jpg' : 'png';
    const out = await c.convertToBlob({ type: opaque ? 'image/jpeg' : 'image/png', quality: 0.92 });
    return { kind, bytes: new Uint8Array(await out.arrayBuffer()), width, height };
  } finally {
    bmp.close();
  }
}

/** Read one picked file into an embeddable image (throws ImageReadError with a
 *  plain-language message). */
export async function prepareImage(file: Blob, name: string): Promise<PreparedImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(bytes);
  if (type === 'heic') throw new ImageReadError('HEIC photos aren’t supported yet. Export them as JPG first (on iPhone: Settings → Camera → Formats → Most Compatible).');
  if (type === 'jpg') {
    const info = jpegInfo(bytes);
    if (info && info.orientation === 1) return { name, kind: 'jpg', bytes, width: info.width, height: info.height, converted: false };
  }
  if (type === 'png') {
    const info = pngInfo(bytes);
    if (info && info.width > 0 && info.height > 0) return { name, kind: 'png', bytes, width: info.width, height: info.height, converted: false };
  }
  const r = await canvasReencode(new Blob([bytes.slice().buffer]));
  return { name, ...r, converted: true };
}

export interface BuildRun { signal?: AbortSignal; onProgress?(done: number, total: number): void }

const abortErr = () => Object.assign(new Error('Cancelled.'), { name: 'AbortError' });

async function embed(doc: PDFDocument, img: PreparedImage): Promise<PDFImage> {
  try {
    return img.kind === 'jpg' ? await doc.embedJpg(img.bytes) : await doc.embedPng(img.bytes);
  } catch {
    // A PNG/JPEG variant pdf-lib can't parse: let the browser decode it.
    if (typeof OffscreenCanvas === 'undefined') throw new ImageReadError(`“${img.name}” couldn’t be added.`);
    const r = await canvasReencode(new Blob([img.bytes.slice().buffer]));
    return r.kind === 'jpg' ? doc.embedJpg(r.bytes) : doc.embedPng(r.bytes);
  }
}

function addImagePage(doc: PDFDocument, image: PDFImage, rotation: Rotation, opts: LayoutOptions): void {
  const shown = rotatedSize(image.width, image.height, rotation);
  const { pageWidth, pageHeight, box } = layoutImage(shown.width, shown.height, opts);
  const page = doc.addPage([pageWidth, pageHeight]);
  const p = rotatedDrawParams(rotation, box);
  page.drawImage(image, { x: p.x, y: p.y, width: p.width, height: p.height, rotate: degrees(p.rotate) });
}

function newDoc(): Promise<PDFDocument> {
  return PDFDocument.create().then((d) => {
    d.setProducer('Casual PDF');
    d.setCreator('Casual PDF — Images to PDF');
    return d;
  });
}

export interface ImageEntry { image: PreparedImage; rotation: Rotation }

/** All images → one PDF, one image per page, in the given order. */
export async function imagesToPdf(entries: ImageEntry[], opts: LayoutOptions, run: BuildRun = {}): Promise<Uint8Array> {
  if (!entries.length) throw new Error('Add at least one image.');
  const doc = await newDoc();
  for (let i = 0; i < entries.length; i++) {
    if (run.signal?.aborted) throw abortErr();
    run.onProgress?.(i, entries.length);
    await new Promise<void>((r) => setTimeout(r, 0));
    addImagePage(doc, await embed(doc, entries[i].image), entries[i].rotation, opts);
  }
  run.onProgress?.(entries.length, entries.length);
  return doc.save();
}

/** One PDF per image, bundled in a ZIP (`<image name>.pdf`). */
export async function imagesToPdfEach(entries: ImageEntry[], opts: LayoutOptions, run: BuildRun = {}): Promise<Blob> {
  if (!entries.length) throw new Error('Add at least one image.');
  const zip = new ZipStoreWriter();
  for (let i = 0; i < entries.length; i++) {
    if (run.signal?.aborted) throw abortErr();
    run.onProgress?.(i, entries.length);
    await new Promise<void>((r) => setTimeout(r, 0));
    const doc = await newDoc();
    addImagePage(doc, await embed(doc, entries[i].image), entries[i].rotation, opts);
    zip.add(`${entries[i].image.name.replace(/\.[^.]+$/, '') || `image-${i + 1}`}.pdf`, await doc.save());
  }
  run.onProgress?.(entries.length, entries.length);
  return zip.finish();
}
