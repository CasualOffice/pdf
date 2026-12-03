// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan to PDF — the app-facing side: a worker client for page detection and
 * processing (deskew + enhance), and `buildScanPdf`, which turns processed
 * pages into a PDF (images-to-pdf.ts) and optionally adds the PaddleOCR
 * invisible text layer ("Make searchable"). Everything stays on the device.
 */
import type { DetectResult, ProcessOptions, ProcessResult } from './scan-raster.ts';
import { imagesToPdf, layoutImage, type LayoutOptions, type PageSizeOption, type PreparedImage } from './images-to-pdf.ts';
import type { OcrPage } from '../ocr/index.ts';

export * from './scan.ts';
export type { DetectResult, ProcessOptions, ProcessResult } from './scan-raster.ts';

type Pending = { resolve: (v: never) => void; reject: (e: Error) => void };

/**
 * One worker per scan session. `detect`/`process` take a Blob (a photo or a
 * camera capture) or an ImageBitmap (a live video frame — ownership passes to
 * the worker). Without Worker/OffscreenCanvas-in-worker support the same code
 * runs on the calling thread.
 */
export class ScanProcessor {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private inThread: Promise<typeof import('./scan-raster.ts')> | null = null;

  constructor() {
    if (typeof Worker === 'undefined') return;
    try {
      this.worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => {
        const m = e.data;
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.type === 'error') p.reject(new Error(m.message));
        else p.resolve(m as never);
      };
      this.worker.onerror = (e) => {
        // The worker itself failed (e.g. no module workers): finish on this thread.
        e.preventDefault?.();
        this.worker?.terminate();
        this.worker = null;
        this.pending.forEach((p) => p.reject(Object.assign(new Error('retry'), { retry: true })));
        this.pending.clear();
      };
    } catch {
      this.worker = null;
    }
  }

  private local() {
    return (this.inThread ??= import('./scan-raster.ts'));
  }

  private async call<T>(msg: Record<string, unknown>, bitmap: ImageBitmap, local: (bm: ImageBitmap) => Promise<T>): Promise<T> {
    if (!this.worker) {
      try { return await local(bitmap); } finally { bitmap.close(); }
    }
    const id = this.nextId++;
    try {
      return await new Promise<T>((resolve, reject) => {
        this.pending.set(id, { resolve: resolve as (v: never) => void, reject });
        this.worker!.postMessage({ ...msg, id, bitmap }, [bitmap]);
      });
    } catch (e) {
      if ((e as { retry?: boolean }).retry) throw Object.assign(new Error('The scanner restarted — please try again.'), { retry: true });
      throw e;
    }
  }

  /** Page corners as fractions of the image, or `quad: null` when none were found. */
  async detect(src: Blob | ImageBitmap, maxSide = 1000): Promise<DetectResult> {
    const bm = src instanceof Blob ? await decode(src) : src;
    return this.call({ type: 'detect', maxSide }, bm, async (b) => (await this.local()).detectBitmap(b, maxSide));
  }

  /** Deskew + enhance + rotate one page. */
  async process(src: Blob, opts: ProcessOptions): Promise<ProcessResult> {
    const bm = await decode(src);
    return this.call({ type: 'process', opts }, bm, async (b) => (await this.local()).processBitmap(b, opts));
  }

  terminate() {
    this.worker?.terminate();
    this.worker = null;
    this.pending.forEach((p) => p.reject(Object.assign(new Error('Cancelled.'), { name: 'AbortError' })));
    this.pending.clear();
  }
}

/** Decode a photo (EXIF orientation applied, like the <img> preview). */
export async function decode(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This photo can’t be read by your browser. Try a JPG or PNG.');
  }
}

export interface ScanPageImage { blob: Blob; width: number; height: number; mime: 'image/jpeg' | 'image/png' }

export type ScanPageSize = Extract<PageSizeOption, 'auto' | 'a4' | 'letter'>;

export interface BuildScanProgress {
  stage: 'pdf' | 'download' | 'recognize' | 'write';
  done: number;
  total: number;
}

export interface BuildScanOptions {
  pageSize: ScanPageSize;
  /** Add an invisible OCR text layer (PaddleOCR, on device). */
  searchable?: boolean;
  signal?: AbortSignal;
  onProgress?(p: BuildScanProgress): void;
}

export interface BuildScanResult { bytes: Uint8Array; pages: number; ocrLines: number }

const abortErr = () => Object.assign(new Error('Cancelled.'), { name: 'AbortError' });

/** Map OCR lines from image pixels into the page (page units = points, top-down). */
export function ocrToPage(p: { width: number; height: number; lines: OcrPage['lines'] }, layout: ReturnType<typeof layoutImage>, pageIndex: number): OcrPage {
  const sx = layout.box.width / p.width;
  const sy = layout.box.height / p.height;
  const top = layout.pageHeight - layout.box.y - layout.box.height;
  return {
    pageIndex,
    width: layout.pageWidth,
    height: layout.pageHeight,
    lines: p.lines.map((l) => ({ ...l, x: layout.box.x + l.x * sx, y: top + l.y * sy, w: l.w * sx, h: l.h * sy, chars: l.chars?.map((c) => ({ ...c, x0: layout.box.x + c.x0 * sx, x1: layout.box.x + c.x1 * sx })) })),
  };
}

export async function buildScanPdf(pages: ScanPageImage[], o: BuildScanOptions): Promise<BuildScanResult> {
  if (!pages.length) throw new Error('Scan at least one page.');
  const layout: LayoutOptions = { pageSize: o.pageSize, orientation: 'auto', margin: 'none' };
  const prepared: PreparedImage[] = [];
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    prepared.push({ name: `page-${i + 1}`, kind: p.mime === 'image/png' ? 'png' : 'jpg', bytes: new Uint8Array(await p.blob.arrayBuffer()), width: p.width, height: p.height, converted: false });
  }
  let bytes = await imagesToPdf(prepared.map((image) => ({ image, rotation: 0 as const })), layout, {
    signal: o.signal,
    onProgress: (done, total) => o.onProgress?.({ stage: 'pdf', done, total }),
  });
  let ocrLines = 0;
  if (o.searchable) {
    if (o.signal?.aborted) throw abortErr();
    const { recognizePages, addTextLayer } = await import('../ocr/index.ts');
    const results = await recognizePages(pages.map((_, i) => i), async (i) => pages[i].blob, {
      signal: o.signal,
      onProgress: (p) => o.onProgress?.({ stage: p.stage, done: p.done, total: p.total }),
    });
    if (o.signal?.aborted) throw abortErr();
    o.onProgress?.({ stage: 'write', done: 0, total: 1 });
    const mapped = results.map((r) => ocrToPage(r, layoutImage(pages[r.pageIndex].width, pages[r.pageIndex].height, layout), r.pageIndex));
    const { MIN_LINE_SCORE } = await import('../ocr/index.ts');
    ocrLines = mapped.reduce((n, p) => n + p.lines.filter((l) => l.score >= MIN_LINE_SCORE).length, 0);
    if (ocrLines) bytes = await addTextLayer(bytes, mapped);
  }
  return { bytes, pages: pages.length, ocrLines };
}
