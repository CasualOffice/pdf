// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Crop pages — NON-DESTRUCTIVE: only the page's /CropBox changes. Nothing is
 * deleted; content outside the box is hidden by readers and comes back with
 * "Remove crop" (CropBox reset to the MediaBox). Not a redaction tool.
 *
 * Geometry is in VISUAL space — the page as a spec-compliant reader displays it
 * (/Rotate applied), measured over the page's CURRENT visible area (its CropBox):
 *  - `rect`: fractions of that area, top-left origin (what the user drags);
 *  - `margins`: points trimmed from each visual edge (the numeric mm inputs).
 * Mapping visual → page space reuses `visualPlacer` (page-furniture.ts) over the
 * CropBox, so a /Rotate-90 page or a MediaBox with a non-zero origin crops where
 * the user pointed. The result is clamped to the MediaBox.
 */
import type { PDFPage } from 'pdf-lib';
import { visualPlacer } from '../page-furniture.ts';
import { loadPdf, savePdf } from './pageedit-util.ts';

export interface FracRect { x: number; y: number; w: number; h: number }
export interface CropMargins { top: number; right: number; bottom: number; left: number }
export interface Box { x: number; y: number; width: number; height: number }

export interface CropRequest {
  /** 1-based page number. */
  page: number;
  /** Area to KEEP, as fractions of the visible page (top-left origin). */
  rect?: FracRect;
  /** Points to trim from each visual edge. */
  margins?: CropMargins;
  /** Remove any crop (CropBox → MediaBox). */
  reset?: boolean;
}

export interface CropResult {
  bytes: Uint8Array;
  /** Pages whose CropBox changed. */
  cropped: number[];
  /** Pages skipped because the crop would leave less than `MIN_SIDE` points. */
  skipped: number[];
}

/** Smallest side (pt) a crop may leave — ¼ inch; anything smaller is a mistake. */
export const MIN_SIDE = 18;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Pure: the new CropBox (page space) for a crop spec on a page whose current
 * visible box is `crop`, inside `media`, with `/Rotate` = `rotation`.
 * Returns null when the result would be smaller than MIN_SIDE on either side.
 */
export function computeCropBox(crop: Box, media: Box, rotation: number, spec: { rect?: FracRect; margins?: CropMargins }): Box | null {
  const fake = { getMediaBox: () => crop, getRotation: () => ({ angle: rotation }) } as unknown as PDFPage;
  const { vw, vh, toPage } = visualPlacer(fake);
  let u0: number, u1: number, v0: number, v1: number; // visual space, v up
  if (spec.rect) {
    const x0 = clamp01(spec.rect.x), y0 = clamp01(spec.rect.y);
    const x1 = clamp01(spec.rect.x + spec.rect.w), y1 = clamp01(spec.rect.y + spec.rect.h);
    u0 = Math.min(x0, x1) * vw; u1 = Math.max(x0, x1) * vw;
    v1 = (1 - Math.min(y0, y1)) * vh; v0 = (1 - Math.max(y0, y1)) * vh;
  } else if (spec.margins) {
    const m = spec.margins;
    u0 = Math.max(0, m.left); u1 = vw - Math.max(0, m.right);
    v0 = Math.max(0, m.bottom); v1 = vh - Math.max(0, m.top);
  } else {
    return { ...crop };
  }
  const pts = [toPage(u0, v0), toPage(u1, v0), toPage(u0, v1), toPage(u1, v1)];
  let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
  let y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
  x0 = Math.max(x0, media.x); y0 = Math.max(y0, media.y);
  x1 = Math.min(x1, media.x + media.width); y1 = Math.min(y1, media.y + media.height);
  if (x1 - x0 < MIN_SIDE || y1 - y0 < MIN_SIDE) return null;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return { x: r(x0), y: r(y0), width: r(x1 - x0), height: r(y1 - y0) };
}

/**
 * Pure: the content bounding box of a rendered page (RGBA, white background) as
 * a fraction rect, padded by `pad` (fraction of the page) and clamped. Pixels
 * darker than `threshold` on any channel count as content. Null for a blank page.
 */
export function contentBounds(rgba: ArrayLike<number>, width: number, height: number, opts: { threshold?: number; pad?: number } = {}): FracRect | null {
  const thr = opts.threshold ?? 245;
  const pad = opts.pad ?? 0.01;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = row + x * 4;
      if (rgba[i] < thr || rgba[i + 1] < thr || rgba[i + 2] < thr) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const x0 = clamp01(minX / width - pad), y0 = clamp01(minY / height - pad);
  const x1 = clamp01((maxX + 1) / width + pad), y1 = clamp01((maxY + 1) / height + pad);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export interface PageGeometry {
  /** Visible (CropBox) size as displayed, in points. */
  width: number;
  height: number;
  rotation: number;
  cropped: boolean;
}

/** Visual size + crop state of every page (for the panel's mm readouts). */
export async function readPageGeometry(src: Uint8Array): Promise<PageGeometry[]> {
  const doc = await loadPdf(src);
  return doc.getPages().map((p) => {
    const c = p.getCropBox();
    const m = p.getMediaBox();
    const rotation = (((p.getRotation().angle % 360) + 360) % 360);
    const swap = rotation === 90 || rotation === 270;
    const same = Math.abs(c.x - m.x) < 0.01 && Math.abs(c.y - m.y) < 0.01 && Math.abs(c.width - m.width) < 0.01 && Math.abs(c.height - m.height) < 0.01;
    return { width: swap ? c.height : c.width, height: swap ? c.width : c.height, rotation, cropped: !same };
  });
}

/** Apply crop requests (one per page). Pages not listed are left untouched. */
export async function cropPages(src: Uint8Array, requests: CropRequest[]): Promise<CropResult> {
  const doc = await loadPdf(src);
  const pages = doc.getPages();
  const cropped: number[] = [];
  const skipped: number[] = [];
  for (const req of requests) {
    const page = pages[req.page - 1];
    if (!page) throw new Error(`Page ${req.page} doesn’t exist.`);
    const media = page.getMediaBox();
    if (req.reset) {
      page.setCropBox(media.x, media.y, media.width, media.height);
      cropped.push(req.page);
      continue;
    }
    const box = computeCropBox(page.getCropBox(), media, page.getRotation().angle, req);
    if (!box) { skipped.push(req.page); continue; }
    page.setCropBox(box.x, box.y, box.width, box.height);
    cropped.push(req.page);
  }
  return { bytes: cropped.length ? await savePdf(doc) : src, cropped, skipped };
}
