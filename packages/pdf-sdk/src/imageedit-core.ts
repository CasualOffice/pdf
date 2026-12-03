// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Edit images — the PDFium page-object engine (Acrobat "Edit a PDF" style).
 *
 * Works on PDFium image page objects (FPDF_PAGEOBJ_IMAGE) in the bundled
 * PDFium-WASM, the same approach as text editing (textedit-pdfium.ts): list the
 * page's image objects with bounds + matrix, change one (matrix / remove / new
 * pixels), FPDFPage_GenerateContent, then save NON-incremental so a deleted or
 * replaced image's bytes are gone from the file (PDFium drops the unreferenced
 * XObject on save — verified with PyMuPDF in verify-edit-images.mjs).
 *
 * This module only takes an already-initialised PDFium handle (no `?url` wasm
 * import, no DOM), so it runs in Node for the unit tests too. The browser glue
 * (module init, load/save, page patch) is imageedit-pdfium.ts.
 *
 * Verified PDFium behaviour on this build (spike, 2026-12-02):
 *  - FPDFPage_RemoveObject is safe for IMAGE objects (the crash noted in
 *    CLAUDE.md was text-object removal during redaction).
 *  - EPDFImageObj_SetJpeg / SetPng (EmbedPDF extensions) must be called with
 *    pages = 0, count = 0 — passing the page handle as the "pages array" traps.
 *    JPEG is passed through (DCTDecode, no re-encode); PNG keeps its alpha.
 *  - FPDFImageObj_GetRenderedBitmap honours the SMask and the object matrix; with
 *    the matrix temporarily set to the pixel size it returns the image upright at
 *    full resolution (BGRA).
 *  - FPDFPageObj_SetIsActive(false) hides an object from rendering (used to paint
 *    the page "without" the image while it is dragged).
 */
import { type Mat, type UV, boundPixels, croppedMatrix, det, uvToPixels } from './imageedit-geometry.ts';

export const FPDF_PAGEOBJ_IMAGE = 3;
export const FPDF_PAGEOBJ_FORM = 5;

/** Max decoded pixels we ever hold for one image (crop / extract / preview):
 *  ~24 MP = 96 MB RGBA. Larger images are processed downscaled (disclosed). */
export const MAX_IMAGE_PIXELS = 24_000_000;
export const MAX_IMAGE_SIDE = 8192;

/** The PDFium calls this module uses (runtime shape of the wrapped module). */
export interface ImagePdfium {
  pdfium: { _malloc(n: number): number; _free(p: number): void; HEAPU8: Uint8Array };
  FPDFPage_CountObjects(page: number): number;
  FPDFPage_GetObject(page: number, index: number): number;
  FPDFPageObj_GetType(obj: number): number;
  FPDFPageObj_GetBounds(obj: number, l: number, b: number, r: number, t: number): boolean;
  FPDFPageObj_GetMatrix(obj: number, out: number): boolean;
  FPDFPageObj_SetMatrix(obj: number, m: number): boolean;
  FPDFPageObj_SetIsActive(obj: number, active: boolean | number): boolean;
  FPDFPageObj_Destroy(obj: number): void;
  FPDFPage_RemoveObject(page: number, obj: number): boolean;
  FPDFPage_GenerateContent(page: number): boolean;
  FPDFFormObj_CountObjects(obj: number): number;
  FPDFFormObj_GetObject(obj: number, index: number): number;
  FPDFImageObj_GetImagePixelSize(obj: number, w: number, h: number): boolean;
  FPDFImageObj_GetImageFilterCount(obj: number): number;
  FPDFImageObj_GetImageFilter(obj: number, index: number, buf: number, len: number): number;
  FPDFImageObj_GetImageDataRaw(obj: number, buf: number, len: number): number;
  FPDFImageObj_GetRenderedBitmap(doc: number, page: number, obj: number): number;
  FPDFImageObj_SetBitmap(pages: number, count: number, obj: number, bitmap: number): boolean;
  EPDFImageObj_SetJpeg(pages: number, count: number, obj: number, data: number, len: number): boolean;
  EPDFImageObj_SetPng(pages: number, count: number, obj: number, data: number, len: number): boolean;
  FPDFBitmap_Create(w: number, h: number, alpha: number): number;
  FPDFBitmap_Destroy(bmp: number): void;
  FPDFBitmap_FillRect(bmp: number, l: number, t: number, w: number, h: number, color: number): void;
  FPDFBitmap_GetBuffer(bmp: number): number;
  FPDFBitmap_GetStride(bmp: number): number;
  FPDFBitmap_GetWidth(bmp: number): number;
  FPDFBitmap_GetHeight(bmp: number): number;
  FPDF_GetPageWidthF(page: number): number;
  FPDF_GetPageHeightF(page: number): number;
  FPDFPage_GetRotation(page: number): number;
  FPDF_RenderPageBitmap(bmp: number, page: number, x: number, y: number, w: number, h: number, rotate: number, flags: number): void;
}

/** One image on a page, as the editor shows it. */
export interface PdfImageObject {
  /** Top-level page-object index (for nested images: the containing form's). */
  index: number;
  /** Index inside the Form XObject when the image is nested (then `locked`). */
  formChild?: number;
  /** Bounding box in PDF user space (bottom-left origin, points). */
  left: number;
  bottom: number;
  right: number;
  top: number;
  matrix: Mat;
  /** Intrinsic pixel size of the image. */
  pixelWidth: number;
  pixelHeight: number;
  /** Stream filters, e.g. ['DCTDecode'] for a JPEG. */
  filters: string[];
  /** Why this image can't be moved/changed here (plain language), or undefined. */
  locked?: string;
}

export const LOCKED_IN_FORM =
  'This picture is part of a grouped graphic in the PDF (a form XObject), so it can’t be moved or changed here. You can still extract it.';

function readBounds(p: ImagePdfium, obj: number): [number, number, number, number] | null {
  const m = p.pdfium;
  const fl = m._malloc(16);
  try {
    if (!p.FPDFPageObj_GetBounds(obj, fl, fl + 4, fl + 8, fl + 12)) return null;
    const f = new Float32Array(m.HEAPU8.buffer, fl, 4);
    return [f[0], f[1], f[2], f[3]];
  } finally {
    m._free(fl);
  }
}

export function readMatrix(p: ImagePdfium, obj: number): Mat {
  const m = p.pdfium;
  const buf = m._malloc(24);
  try {
    p.FPDFPageObj_GetMatrix(obj, buf);
    return Array.from(new Float32Array(m.HEAPU8.buffer, buf, 6)) as Mat;
  } finally {
    m._free(buf);
  }
}

export function writeMatrix(p: ImagePdfium, obj: number, mtx: Mat): void {
  const m = p.pdfium;
  const buf = m._malloc(24);
  try {
    new Float32Array(m.HEAPU8.buffer, buf, 6).set(mtx);
    if (!p.FPDFPageObj_SetMatrix(obj, buf)) throw new Error('The image position couldn’t be changed.');
  } finally {
    m._free(buf);
  }
}

function pixelSize(p: ImagePdfium, obj: number): [number, number] {
  const m = p.pdfium;
  const buf = m._malloc(8);
  try {
    if (!p.FPDFImageObj_GetImagePixelSize(obj, buf, buf + 4)) return [0, 0];
    const u = new Uint32Array(m.HEAPU8.buffer, buf, 2);
    return [u[0], u[1]];
  } finally {
    m._free(buf);
  }
}

function filters(p: ImagePdfium, obj: number): string[] {
  const m = p.pdfium;
  const n = p.FPDFImageObj_GetImageFilterCount(obj);
  const out: string[] = [];
  const buf = m._malloc(64);
  try {
    for (let i = 0; i < n; i++) {
      const len = p.FPDFImageObj_GetImageFilter(obj, i, buf, 64);
      let s = '';
      for (let k = 0; k < Math.min(Math.max(len - 1, 0), 63); k++) s += String.fromCharCode(m.HEAPU8[buf + k]);
      out.push(s);
    }
  } finally {
    m._free(buf);
  }
  return out;
}

function describe(p: ImagePdfium, obj: number, index: number, formChild?: number): PdfImageObject | null {
  const b = readBounds(p, obj);
  if (!b) return null;
  const [left, bottom, right, top] = b;
  if (!(right > left) || !(top > bottom)) return null;
  const [pw, ph] = pixelSize(p, obj);
  return {
    index,
    formChild,
    left,
    bottom,
    right,
    top,
    matrix: readMatrix(p, obj),
    pixelWidth: pw,
    pixelHeight: ph,
    filters: filters(p, obj),
    locked: formChild != null ? LOCKED_IN_FORM : undefined,
  };
}

/** Every image on the page: top-level ones (editable) and images nested one
 *  level inside Form XObjects (listed so they can be explained + extracted). */
export function listImageObjects(p: ImagePdfium, page: number): PdfImageObject[] {
  const out: PdfImageObject[] = [];
  const n = p.FPDFPage_CountObjects(page);
  for (let i = 0; i < n; i++) {
    const obj = p.FPDFPage_GetObject(page, i);
    if (!obj) continue;
    const t = p.FPDFPageObj_GetType(obj);
    if (t === FPDF_PAGEOBJ_IMAGE) {
      const d = describe(p, obj, i);
      if (d && !(d.left < -1000 || d.bottom < -1000)) out.push(d);
    } else if (t === FPDF_PAGEOBJ_FORM) {
      const k = p.FPDFFormObj_CountObjects(obj);
      for (let j = 0; j < k && j < 2000; j++) {
        const child = p.FPDFFormObj_GetObject(obj, j);
        if (child && p.FPDFPageObj_GetType(child) === FPDF_PAGEOBJ_IMAGE) {
          const d = describe(p, child, i, j);
          if (d) out.push(d);
        }
      }
    }
  }
  return out;
}

/** Resolve a (top-level) image object, or fail in plain language. */
export function imageAt(p: ImagePdfium, page: number, index: number, formChild?: number): number {
  const obj = p.FPDFPage_GetObject(page, index);
  if (obj && formChild != null) {
    const child = p.FPDFPageObj_GetType(obj) === FPDF_PAGEOBJ_FORM ? p.FPDFFormObj_GetObject(obj, formChild) : 0;
    if (child && p.FPDFPageObj_GetType(child) === FPDF_PAGEOBJ_IMAGE) return child;
  } else if (obj && p.FPDFPageObj_GetType(obj) === FPDF_PAGEOBJ_IMAGE) {
    return obj;
  }
  throw new Error('That image is no longer on the page — it may have been changed. Nothing was edited.');
}

/** An edit to one image object. */
export type ImageOp =
  /** Move / resize / rotate / flip — the new object matrix. */
  | { kind: 'matrix'; index: number; matrix: Mat }
  | { kind: 'delete'; index: number }
  /** New pixels in the same place. `matrix` (optional) re-fits the frame. */
  | { kind: 'replace'; index: number; data: Uint8Array; mime: 'image/jpeg' | 'image/png'; matrix?: Mat }
  /** Keep only `uv` of the image (pixels outside it are removed from the file). */
  | { kind: 'crop'; index: number; uv: UV };

/** Raw RGBA (top-left origin, straight alpha). */
export interface Rgba {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/**
 * Render ONE image object upright at (up to) its native resolution, with its
 * soft mask: the matrix is temporarily set to the pixel size, the object is
 * rasterised by PDFium, then the matrix is restored. Bounded to MAX_IMAGE_PIXELS.
 */
export function renderImageUpright(p: ImagePdfium, doc: number, page: number, obj: number, maxPixels = MAX_IMAGE_PIXELS, maxSide = MAX_IMAGE_SIDE): Rgba & { scale: number } {
  const [pw, ph] = pixelSize(p, obj);
  if (!pw || !ph) throw new Error('This image’s pixels can’t be read.');
  const { width, height, scale } = boundPixels(pw, ph, maxPixels, maxSide);
  const saved = readMatrix(p, obj);
  writeMatrix(p, obj, [width, 0, 0, height, 0, 0]);
  let bmp = 0;
  try {
    bmp = p.FPDFImageObj_GetRenderedBitmap(doc, page, obj);
    if (!bmp) throw new Error('Not enough memory to read this image.');
    return { ...bitmapToRgba(p, bmp), scale };
  } finally {
    if (bmp) p.FPDFBitmap_Destroy(bmp);
    writeMatrix(p, obj, saved);
  }
}

/** Render ONE image object as it appears on the page (rotation/flip applied),
 *  `pxPerPt` pixels per point, capped at `maxSide` — the drag preview. */
export function renderImageAsPlaced(p: ImagePdfium, doc: number, page: number, obj: number, pxPerPt: number, maxSide = 2048): Rgba {
  const saved = readMatrix(p, obj);
  const b = readBounds(p, obj);
  if (!b) throw new Error('This image can’t be read.');
  const w = (b[2] - b[0]) * pxPerPt;
  const h = (b[3] - b[1]) * pxPerPt;
  const k = Math.min(pxPerPt, (maxSide / Math.max(w, h, 1)) * pxPerPt);
  writeMatrix(p, obj, saved.map((v) => v * k) as Mat);
  let bmp = 0;
  try {
    bmp = p.FPDFImageObj_GetRenderedBitmap(doc, page, obj);
    if (!bmp) throw new Error('Not enough memory to preview this image.');
    return bitmapToRgba(p, bmp);
  } finally {
    if (bmp) p.FPDFBitmap_Destroy(bmp);
    writeMatrix(p, obj, saved);
  }
}

function bitmapToRgba(p: ImagePdfium, bmp: number): Rgba {
  const w = p.FPDFBitmap_GetWidth(bmp);
  const h = p.FPDFBitmap_GetHeight(bmp);
  const stride = p.FPDFBitmap_GetStride(bmp);
  const ptr = p.FPDFBitmap_GetBuffer(bmp);
  const heap = p.pdfium.HEAPU8;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = ptr + y * stride;
    for (let x = 0; x < w; x++) {
      const si = row + x * 4; // BGRA
      const di = (y * w + x) * 4;
      out[di] = heap[si + 2];
      out[di + 1] = heap[si + 1];
      out[di + 2] = heap[si];
      out[di + 3] = heap[si + 3];
    }
  }
  return { width: w, height: h, rgba: out };
}

/** Put RGBA pixels into an image object (Flate; an alpha channel becomes an SMask). */
function setPixels(p: ImagePdfium, obj: number, img: Rgba): void {
  // Fully opaque → no alpha channel (otherwise PDFium writes a useless SMask).
  let opaque = true;
  for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] !== 255) { opaque = false; break; }
  const bmp = p.FPDFBitmap_Create(img.width, img.height, opaque ? 0 : 1);
  if (!bmp) throw new Error('Not enough memory to update this image.');
  try {
    const stride = p.FPDFBitmap_GetStride(bmp);
    const ptr = p.FPDFBitmap_GetBuffer(bmp);
    const heap = p.pdfium.HEAPU8;
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const si = (y * img.width + x) * 4;
        const di = ptr + y * stride + x * 4;
        heap[di] = img.rgba[si + 2];
        heap[di + 1] = img.rgba[si + 1];
        heap[di + 2] = img.rgba[si];
        heap[di + 3] = opaque ? 255 : img.rgba[si + 3];
      }
    }
    if (!p.FPDFImageObj_SetBitmap(0, 0, obj, bmp)) throw new Error('The image couldn’t be updated.');
  } finally {
    p.FPDFBitmap_Destroy(bmp);
  }
}

export function cropRgba(img: Rgba, r: { x: number; y: number; w: number; h: number }): Rgba {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const s = ((r.y + y) * img.width + r.x) * 4;
    out.set(img.rgba.subarray(s, s + r.w * 4), y * r.w * 4);
  }
  return { width: r.w, height: r.h, rgba: out };
}

/** Read the pixels a crop keeps + the matrix that keeps them in place. The
 *  browser glue re-encodes them (JPEG for a photo, PNG otherwise) and applies a
 *  'replace' — so a cropped photo stays a compact JPEG. */
export function prepareCrop(p: ImagePdfium, doc: number, page: number, index: number, uv: UV): { pixels: Rgba; matrix: Mat; photo: boolean; downscaled: boolean } {
  const obj = imageAt(p, page, index);
  const full = renderImageUpright(p, doc, page, obj);
  const r = uvToPixels(uv, full.width, full.height);
  const kept: UV = { u0: r.x / full.width, u1: (r.x + r.w) / full.width, v0: 1 - (r.y + r.h) / full.height, v1: 1 - r.y / full.height };
  const f = filters(p, obj);
  return { pixels: cropRgba(full, r), matrix: croppedMatrix(readMatrix(p, obj), kept), photo: f.includes('DCTDecode') || f.includes('JPXDecode'), downscaled: full.scale < 1 };
}

/** Apply `op` to the loaded page (no save — the caller generates + saves). */
export function applyImageOp(p: ImagePdfium, doc: number, page: number, op: ImageOp): void {
  const obj = imageAt(p, page, op.index);
  const m = p.pdfium;
  switch (op.kind) {
    case 'matrix': {
      if (op.matrix.some((v) => !Number.isFinite(v)) || Math.abs(det(op.matrix)) < 1e-6) throw new Error('That size is too small for an image.');
      writeMatrix(p, obj, op.matrix);
      return;
    }
    case 'delete': {
      if (!p.FPDFPage_RemoveObject(page, obj)) throw new Error('The image couldn’t be removed.');
      p.FPDFPageObj_Destroy(obj); // removed objects are owned by the caller
      return;
    }
    case 'replace': {
      // PDFium accepts garbage here without complaint — check the magic bytes.
      const d = op.data;
      const isPng = d.length > 8 && d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47;
      const isJpeg = d.length > 3 && d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff;
      if (!(op.mime === 'image/png' ? isPng : isJpeg)) throw new Error('That picture couldn’t be read. Use a PNG or JPEG file.');
      const ptr = m._malloc(op.data.length);
      if (!ptr) throw new Error('Not enough memory for that picture.');
      try {
        m.HEAPU8.set(op.data, ptr);
        const ok = op.mime === 'image/jpeg' ? p.EPDFImageObj_SetJpeg(0, 0, obj, ptr, op.data.length) : p.EPDFImageObj_SetPng(0, 0, obj, ptr, op.data.length);
        if (!ok) throw new Error('That picture couldn’t be read. Use a PNG or JPEG file.');
      } finally {
        m._free(ptr);
      }
      if (op.matrix) writeMatrix(p, obj, op.matrix);
      return;
    }
    case 'crop': {
      const full = renderImageUpright(p, doc, page, obj);
      const r = uvToPixels(op.uv, full.width, full.height);
      const cropped = cropRgba(full, r);
      // The kept pixel rect, back in unit-square terms (pixel-snapped).
      const uv: UV = { u0: r.x / full.width, u1: (r.x + r.w) / full.width, v0: 1 - (r.y + r.h) / full.height, v1: 1 - r.y / full.height };
      const mtx = croppedMatrix(readMatrix(p, obj), uv);
      setPixels(p, obj, cropped);
      writeMatrix(p, obj, mtx);
      return;
    }
  }
}

/** The image's stored bytes for "Extract image": a JPEG / JPEG 2000 stream is
 *  returned exactly as embedded; anything else is decoded to RGBA (bounded) for
 *  the caller to encode as PNG. */
export function extractImage(p: ImagePdfium, doc: number, page: number, index: number, formChild?: number): { kind: 'jpeg' | 'jp2'; bytes: Uint8Array } | { kind: 'rgba'; image: Rgba } {
  const obj = imageAt(p, page, index, formChild);
  const f = filters(p, obj);
  if (f.length === 1 && (f[0] === 'DCTDecode' || f[0] === 'JPXDecode')) {
    const m = p.pdfium;
    const n = p.FPDFImageObj_GetImageDataRaw(obj, 0, 0);
    if (n > 0) {
      const buf = m._malloc(n);
      if (buf) {
        try {
          p.FPDFImageObj_GetImageDataRaw(obj, buf, n);
          return { kind: f[0] === 'DCTDecode' ? 'jpeg' : 'jp2', bytes: m.HEAPU8.slice(buf, buf + n) };
        } finally {
          m._free(buf);
        }
      }
    }
  }
  return { kind: 'rgba', image: renderImageUpright(p, doc, page, obj) };
}

/** Render the page (native orientation, no annotations, on white) at `widthPx`,
 *  optionally with one top-level object hidden — the drag background. */
export function renderPageWithout(p: ImagePdfium, page: number, widthPx: number, hideIndex?: number): Rgba {
  const hidden = hideIndex != null ? p.FPDFPage_GetObject(page, hideIndex) : 0;
  if (hidden) p.FPDFPageObj_SetIsActive(hidden, 0);
  try {
    const rot = ((p.FPDFPage_GetRotation(page) % 4) + 4) % 4;
    const dw = p.FPDF_GetPageWidthF(page);
    const dh = p.FPDF_GetPageHeightF(page);
    const [nw, nh] = rot % 2 ? [dh, dw] : [dw, dh];
    const w = Math.max(1, Math.round(widthPx));
    const h = Math.max(1, Math.round((widthPx * nh) / nw));
    const bmp = p.FPDFBitmap_Create(w, h, 0);
    if (!bmp) throw new Error('Not enough memory to draw this page.');
    try {
      p.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
      p.FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, (4 - rot) % 4, 0);
      const out = bitmapToRgba(p, bmp);
      for (let i = 3; i < out.rgba.length; i += 4) out.rgba[i] = 255;
      return out;
    } finally {
      p.FPDFBitmap_Destroy(bmp);
    }
  } finally {
    if (hidden) p.FPDFPageObj_SetIsActive(hidden, 1);
  }
}
