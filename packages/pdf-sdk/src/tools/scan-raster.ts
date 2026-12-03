// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan to PDF — canvas glue around the pure maths in scan.ts. Runs inside the
 * scan worker (scan.worker.ts) or, without workers, on the calling thread.
 * Coordinates in and out are FRACTIONS of the source image (0..1), so the UI
 * never has to know the decoded pixel size.
 */
import { findDocumentQuad, outputSize, rotateQuad, warpPerspective, enhance, type EnhanceMode, type Pt, type Quad, type ScanRotation } from './scan.ts';

/** Above this the photo is downsampled before warping (memory: 4 bytes/px × 2 buffers). */
export const MAX_SOURCE_PIXELS = 16_000_000;
/** Long side of a processed page: A4 at ~200 dpi — sharp for OCR and print, sane file size. */
export const MAX_OUTPUT_SIDE = 2339;

type Canvas2D = OffscreenCanvasRenderingContext2D;

function canvas(w: number, h: number): { c: OffscreenCanvas; g: Canvas2D } {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true }) as Canvas2D | null;
  if (!g) throw new Error('Not enough memory to process this photo.');
  return { c, g };
}

function pixels(src: ImageBitmap, maxSide: number, maxPixels = Infinity): { data: Uint8ClampedArray; w: number; h: number } {
  const f = Math.min(1, maxSide / Math.max(src.width, src.height), Math.sqrt(maxPixels / (src.width * src.height)));
  const w = Math.max(1, Math.round(src.width * f));
  const h = Math.max(1, Math.round(src.height * f));
  const { g } = canvas(w, h);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, w, h);
  return { data: g.getImageData(0, 0, w, h).data, w, h };
}

export interface DetectResult { quad: Quad | null; confidence: number }

/** Find the page corners (fractions of the image), or null. */
export function detectBitmap(src: ImageBitmap, maxSide = 1000): DetectResult {
  const { data, w, h } = pixels(src, maxSide);
  const r = findDocumentQuad(data, w, h, { refineSide: maxSide });
  if (!r) return { quad: null, confidence: 0 };
  // Pull the corners ~2 px inside the found edge so no sliver of the table
  // (the half-covered edge pixels) survives into the page.
  const c = r.quad.reduce((s, p) => ({ x: s.x + p.x / 4, y: s.y + p.y / 4 }), { x: 0, y: 0 });
  const quad = r.quad.map((p) => {
    const dx = c.x - p.x, dy = c.y - p.y, d = Math.hypot(dx, dy) || 1;
    const k = Math.min(2.5, d * 0.02) / d;
    return { x: (p.x + dx * k) / w, y: (p.y + dy * k) / h };
  }) as Quad;
  return { quad, confidence: r.confidence };
}

export interface ProcessOptions {
  /** Corners as fractions of the source image. */
  quad: Quad;
  mode: EnhanceMode;
  rotation: ScanRotation;
  maxSide?: number;
}

export interface ProcessResult { blob: Blob; width: number; height: number; mime: 'image/jpeg' | 'image/png' }

/** Deskew + enhance + rotate one page; returns an encoded image ready for the PDF. */
export async function processBitmap(src: ImageBitmap, o: ProcessOptions): Promise<ProcessResult> {
  const { data, w, h } = pixels(src, Infinity, MAX_SOURCE_PIXELS);
  const quadPx = o.quad.map((p: Pt) => ({ x: p.x * w, y: p.y * h })) as Quad;
  const upright = outputSize(quadPx, w, h, o.maxSide ?? MAX_OUTPUT_SIDE);
  const q = rotateQuad(quadPx, o.rotation);
  const sideways = o.rotation % 180 !== 0;
  const width = sideways ? upright.height : upright.width;
  const height = sideways ? upright.width : upright.height;
  const out = warpPerspective(data, w, h, q, width, height);
  enhance(out, width, height, o.mode);
  const { c, g } = canvas(width, height);
  g.putImageData(new ImageData(out as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  // Black & white compresses far better (and stays crisp) as PNG; photos as JPEG.
  const mime = o.mode === 'bw' ? 'image/png' : 'image/jpeg';
  const blob = await c.convertToBlob(mime === 'image/png' ? { type: mime } : { type: mime, quality: 0.86 });
  return { blob, width, height, mime };
}
