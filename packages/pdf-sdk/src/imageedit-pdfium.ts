// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Edit images — browser glue over imageedit-core.ts: loads the bytes into the
 * shared PDFium-WASM (textedit-pdfium.ts), runs one edit, regenerates the page
 * content and saves non-incremental. Also the pixel work that needs a canvas
 * (decode a replacement picture, encode a crop / an extracted image).
 *
 * Memory is bounded: a replacement picture larger than MAX_IMAGE_PIXELS or
 * MAX_IMAGE_SIDE is downscaled before it reaches the WASM heap; crops and
 * extractions decode at most MAX_IMAGE_PIXELS; drag previews are ≤ 2048 px.
 */
import { ensurePdfium, resetPdfium, saveDoc, withPage, type Pdfium } from './textedit-pdfium';
import {
  type ImageOp,
  type ImagePdfium,
  type PdfImageObject,
  type Rgba,
  MAX_IMAGE_PIXELS,
  MAX_IMAGE_SIDE,
  applyImageOp,
  extractImage as coreExtract,
  imageAt,
  listImageObjects,
  prepareCrop,
  renderImageAsPlaced,
  renderPageWithout,
} from './imageedit-core';
import { type Mat, type UV, bboxOf, boundPixels, fitContain } from './imageedit-geometry';

export type { PdfImageObject } from './imageedit-core';

const asImg = (p: Pdfium) => p as unknown as ImagePdfium;

/** Turn a WASM trap into a plain message (and reset the module). */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === 'unreachable' || e instanceof WebAssembly.RuntimeError || /memory access out of bounds|Aborted/i.test(msg)) {
      resetPdfium();
      throw new Error('The PDF engine ran out of room on that image — the document is unchanged. Try a smaller picture, or try again.');
    }
    throw e;
  }
}

export async function listImages(src: Uint8Array, pageIndex: number): Promise<PdfImageObject[]> {
  return guarded(() => withPage(src, pageIndex, (p, _doc, page) => listImageObjects(asImg(p), page)));
}

/* ── Canvas helpers ─────────────────────────────────────────────────────── */

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export async function rgbaToBlob(img: Rgba, type: 'image/png' | 'image/jpeg' = 'image/png', quality = 0.92): Promise<Blob> {
  const c = canvasOf(img.width, img.height);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('This browser can’t process images here.');
  if (type === 'image/jpeg') {
    // JPEG has no alpha: composite on white, not black.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, img.width, img.height);
    const tmp = canvasOf(img.width, img.height);
    tmp.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.width, img.height), 0, 0);
    ctx.drawImage(tmp, 0, 0);
  } else {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.width, img.height), 0, 0);
  }
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, quality));
  c.width = c.height = 0; // release the backing store now
  if (!blob) throw new Error('The image couldn’t be encoded.');
  return blob;
}

/** Sniff PNG / JPEG from magic bytes (the file extension can lie). */
export function sniffImage(b: Uint8Array): 'image/png' | 'image/jpeg' | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}

/** A replacement picture, validated + bounded, ready for the engine. */
export interface PreparedPicture {
  data: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  downscaled: boolean;
}

const MAX_FILE_BYTES = 40 * 1024 * 1024;

export async function preparePicture(file: Blob): Promise<PreparedPicture> {
  if (file.size > 200 * 1024 * 1024) throw new Error('That picture is too large (over 200 MB). Choose a smaller PNG or JPEG.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImage(bytes);
  if (!mime) throw new Error('That file isn’t a PNG or JPEG picture. Choose a .png or .jpg file.');
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
  } catch {
    throw new Error('That picture couldn’t be opened — the file may be damaged.');
  }
  try {
    const w = bmp.width;
    const h = bmp.height;
    const bound = boundPixels(w, h, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE);
    if (bound.scale >= 1 && bytes.length <= MAX_FILE_BYTES) return { data: bytes, mime, width: w, height: h, downscaled: false };
    // Too big for the engine's heap: downscale (keeping the format family).
    const c = canvasOf(bound.width, bound.height);
    const ctx = c.getContext('2d')!;
    if (mime === 'image/jpeg') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, bound.width, bound.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, mime, 0.9));
    c.width = c.height = 0;
    if (!blob) throw new Error('That picture couldn’t be resized for the PDF.');
    return { data: new Uint8Array(await blob.arrayBuffer()), mime, width: bound.width, height: bound.height, downscaled: true };
  } finally {
    bmp.close();
  }
}

/* ── Edits ──────────────────────────────────────────────────────────────── */

/** An edit as the UI expresses it. */
export type ImageEdit =
  | { kind: 'matrix'; index: number; matrix: Mat }
  | { kind: 'delete'; index: number }
  | { kind: 'replace'; index: number; picture: PreparedPicture }
  | { kind: 'crop'; index: number; uv: UV };

export interface ImageEditResult {
  bytes: Uint8Array;
  /** A plain-language disclosure for the banner (e.g. downscaled), or null. */
  note: string | null;
}

export async function editImage(src: Uint8Array, pageIndex: number, edit: ImageEdit): Promise<ImageEditResult> {
  return guarded(() =>
    withPage(src, pageIndex, async (pp, doc, page) => {
      const p = asImg(pp);
      let note: string | null = null;
      let op: ImageOp;
      if (edit.kind === 'replace') {
        // Keep the frame: the new picture is fitted (aspect kept, centred,
        // upright) inside the old image's box on the page.
        const old = bboxOf(listOne(p, page, edit.index).matrix);
        op = { kind: 'replace', index: edit.index, data: edit.picture.data, mime: edit.picture.mime, matrix: fitContain(old, edit.picture.width / edit.picture.height) };
        if (edit.picture.downscaled) note = `The new picture was very large, so it was resized to ${edit.picture.width} × ${edit.picture.height} pixels to fit in the PDF.`;
      } else if (edit.kind === 'crop') {
        const c = prepareCrop(p, doc, page, edit.index, edit.uv);
        const type = c.photo ? 'image/jpeg' : 'image/png';
        const blob = await rgbaToBlob(c.pixels, type);
        op = { kind: 'replace', index: edit.index, data: new Uint8Array(await blob.arrayBuffer()), mime: type, matrix: c.matrix };
        note = c.photo
          ? 'Cropped — the parts you cut off are removed from the file. The photo was saved again as a JPEG.'
          : 'Cropped — the parts you cut off are removed from the file.';
        if (c.downscaled) note += ' This image was very large, so the kept part was saved at a reduced resolution.';
      } else {
        op = edit;
      }
      applyImageOp(p, doc, page, op);
      if (!pp.FPDFPage_GenerateContent(page)) throw new Error('The page couldn’t be updated. Nothing was changed.');
      return { bytes: saveDoc(pp, doc), note };
    }),
  );
}

function listOne(p: ImagePdfium, page: number, index: number): PdfImageObject {
  imageAt(p, page, index); // throws in plain language when it's gone
  const hit = listImageObjects(p, page).find((x) => x.index === index && x.formChild == null);
  if (!hit) throw new Error('That image is no longer on the page. Nothing was edited.');
  return hit;
}

/** "Extract image": the original JPEG bytes when embedded as JPEG, otherwise a PNG. */
export async function extractImageFile(src: Uint8Array, pageIndex: number, img: Pick<PdfImageObject, 'index' | 'formChild'>): Promise<{ blob: Blob; ext: string }> {
  return guarded(() =>
    withPage(src, pageIndex, async (pp, doc, page) => {
      const r = coreExtract(asImg(pp), doc, page, img.index, img.formChild);
      if (r.kind !== 'rgba') {
        const jpeg = r.kind === 'jpeg';
        return { blob: new Blob([r.bytes as BlobPart], { type: jpeg ? 'image/jpeg' : 'image/jp2' }), ext: jpeg ? 'jpg' : 'jp2' };
      }
      return { blob: await rgbaToBlob(r.image, 'image/png'), ext: 'png' };
    }),
  );
}

/**
 * Drag assets for one image: the page rendered WITHOUT it (shown under the
 * moving image so the original spot is already empty — no ghost double) and the
 * image as placed (rotation/flip baked) to move/stretch live. Object URLs —
 * the caller revokes them.
 */
export async function renderDragAssets(src: Uint8Array, pageIndex: number, index: number, pageWidthPx: number): Promise<{ background: string; image: string }> {
  return guarded(() =>
    withPage(src, pageIndex, async (pp, doc, page) => {
      const p = asImg(pp);
      const obj = imageAt(p, page, index);
      const pxPerPt = pageWidthPx / Math.max(1, pp.FPDF_GetPageWidthF(page));
      const bg = renderPageWithout(p, page, pageWidthPx, index);
      const im = renderImageAsPlaced(p, doc, page, obj, Math.max(1, pxPerPt));
      const [b, i] = await Promise.all([rgbaToBlob(bg, 'image/png'), rgbaToBlob(im, 'image/png')]);
      return { background: URL.createObjectURL(b), image: URL.createObjectURL(i) };
    }),
  );
}

/** Warm the engine (entering Edit). */
export function preloadImageEngine(): void {
  ensurePdfium().catch(() => {});
}
