// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Rotate pages — adds to each page's existing /Rotate (lossless: content,
 * text and annotations are untouched; only the display orientation changes).
 * Selection by filter: all / odd / even / a range / only landscape / only
 * portrait (orientation as DISPLAYED, i.e. after the page's current /Rotate).
 */
import { loadPdf, savePdf } from './pageedit-util.ts';

export type RotateFilter = 'all' | 'odd' | 'even' | 'range' | 'landscape' | 'portrait';

export interface PageShape {
  /** Visible (CropBox) width/height in page space, before /Rotate. */
  width: number;
  height: number;
  /** Current /Rotate in degrees. */
  rotation: number;
}

/** Normalise any angle to 0/90/180/270. */
export function normAngle(deg: number): number {
  return ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
}

/** Pure: which pages (1-based) a filter selects. `range` must be given for 'range'. */
export function selectPages(shapes: PageShape[], filter: RotateFilter, range?: number[]): number[] {
  const out: number[] = [];
  shapes.forEach((s, i) => {
    const n = i + 1;
    const swap = normAngle(s.rotation) % 180 === 90;
    const vw = swap ? s.height : s.width;
    const vh = swap ? s.width : s.height;
    const ok =
      filter === 'all' ? true
      : filter === 'odd' ? n % 2 === 1
      : filter === 'even' ? n % 2 === 0
      : filter === 'landscape' ? vw > vh
      : filter === 'portrait' ? vh >= vw
      : (range ?? []).includes(n);
    if (ok) out.push(n);
  });
  return out;
}

export async function readPageShapes(src: Uint8Array): Promise<PageShape[]> {
  const doc = await loadPdf(src);
  return doc.getPages().map((p) => {
    const c = p.getCropBox();
    return { width: c.width, height: c.height, rotation: normAngle(p.getRotation().angle) };
  });
}

export interface RotateOptions {
  /** Degrees to ADD (clockwise): 90, 180, -90 (= 270). */
  delta: number;
  filter: RotateFilter;
  /** 1-based pages, for filter 'range'. */
  range?: number[];
}

export interface RotateResult {
  bytes: Uint8Array;
  rotated: number[];
}

export async function rotatePages(src: Uint8Array, opts: RotateOptions): Promise<RotateResult> {
  const { degrees } = await import('pdf-lib');
  if (normAngle(opts.delta) === 0) throw new Error('Choose a rotation (90°, 180° or −90°).');
  const doc = await loadPdf(src);
  const pages = doc.getPages();
  const shapes = pages.map((p) => {
    const c = p.getCropBox();
    return { width: c.width, height: c.height, rotation: normAngle(p.getRotation().angle) };
  });
  const rotated = selectPages(shapes, opts.filter, opts.range);
  for (const n of rotated) {
    const p = pages[n - 1];
    p.setRotation(degrees(normAngle(normAngle(p.getRotation().angle) + opts.delta)));
  }
  return { bytes: rotated.length ? await savePdf(doc) : src, rotated };
}
