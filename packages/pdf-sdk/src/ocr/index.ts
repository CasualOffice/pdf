// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * OCR — make scanned PDFs searchable and selectable.
 *
 * PaddleOCR PP-OCRv5 (official PaddlePaddle ONNX models, Apache-2.0) runs in a
 * Web Worker on onnxruntime-web (MIT). Recognised lines are written back into
 * the PDF as an INVISIBLE text layer (text render mode 3) positioned over the
 * scan, so search, selection, copy, AI and screen readers all work while the
 * page looks exactly the same.
 */
import type { PageText } from '../extract';

export interface OcrLine { text: string; score: number; x: number; y: number; w: number; h: number }
export interface OcrPage { pageIndex: number; width: number; height: number; lines: OcrLine[] }
export interface OcrProgress {
  stage: 'download' | 'recognize';
  /** download: bytes so far / total; recognize: pages done / total. */
  done: number;
  total: number;
}

/** Heuristic: a document is "scanned" when its first pages carry (almost) no text. */
export function looksScanned(pages: Pick<PageText, 'text'>[], sample = 3): boolean {
  const first = pages.slice(0, sample);
  if (!first.length) return false;
  const chars = first.reduce((n, p) => n + (p.text ?? '').replace(/\s+/g, '').length, 0);
  return chars < 20 * first.length;
}

/** One OCR worker for a session; terminate() frees the models' memory. */
export class OcrSession {
  private worker: Worker;
  private nextId = 1;
  private waiters = new Map<number, { resolve: (r: Omit<OcrPage, 'pageIndex'>) => void; reject: (e: Error) => void }>();
  private onProgress?: (p: OcrProgress) => void;

  constructor(onProgress?: (p: OcrProgress) => void) {
    this.onProgress = onProgress;
    this.worker = new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') this.onProgress?.({ stage: 'download', done: m.loaded, total: m.total });
      else if (m.type === 'result') {
        this.waiters.get(m.id)?.resolve({ width: m.width, height: m.height, lines: m.lines });
        this.waiters.delete(m.id);
      } else if (m.type === 'error') {
        const err = new Error(m.message);
        if (m.id && this.waiters.has(m.id)) { this.waiters.get(m.id)!.reject(err); this.waiters.delete(m.id); }
        else this.waiters.forEach((w) => w.reject(err));
      }
    };
  }

  /** Recognise one rendered page image. */
  async page(pageIndex: number, image: Blob): Promise<OcrPage> {
    const bitmap = await createImageBitmap(image);
    const id = this.nextId++;
    const res = await new Promise<Omit<OcrPage, 'pageIndex'>>((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'page', id, bitmap }, [bitmap]);
    });
    return { pageIndex, ...res };
  }

  terminate() {
    this.worker.terminate();
    this.waiters.forEach((w) => w.reject(new Error('OCR cancelled')));
    this.waiters.clear();
  }
}

/**
 * Recognise `pageIndices` using `render(pageIndex)` (returns a page image in the
 * page's native orientation), reporting progress; honours `signal`.
 */
export async function recognizePages(
  pageIndices: number[],
  render: (pageIndex: number) => Promise<Blob>,
  opts: { onProgress?: (p: OcrProgress) => void; signal?: AbortSignal } = {},
): Promise<OcrPage[]> {
  const session = new OcrSession(opts.onProgress);
  const abort = () => session.terminate();
  opts.signal?.addEventListener('abort', abort);
  try {
    const out: OcrPage[] = [];
    for (let i = 0; i < pageIndices.length; i++) {
      if (opts.signal?.aborted) throw new DOMException('OCR cancelled', 'AbortError');
      opts.onProgress?.({ stage: 'recognize', done: i, total: pageIndices.length });
      out.push(await session.page(pageIndices[i], await render(pageIndices[i])));
    }
    opts.onProgress?.({ stage: 'recognize', done: pageIndices.length, total: pageIndices.length });
    return out;
  } finally {
    opts.signal?.removeEventListener('abort', abort);
    session.terminate();
  }
}

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/;

/**
 * Write OCR results into the PDF as an invisible, searchable text layer. Each
 * line is placed over its box (y-flipped into PDF space, MediaBox-origin aware)
 * and horizontally scaled to the box width so selection highlights line up.
 */
export async function addTextLayer(bytes: Uint8Array, pages: OcrPage[]): Promise<Uint8Array> {
  const lib = await import('pdf-lib');
  const { PDFDocument, pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize, setTextRenderingMode, TextRenderingMode, setCharacterSqueeze, setTextMatrix, showText } = lib;
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const { fetchNotoFont } = await import('../textedit-fonts');
  const pdf = await PDFDocument.load(bytes);
  pdf.registerFontkit(fontkit);
  const all = pages.flatMap((p) => p.lines.map((l) => l.text)).join('');
  const latin = await pdf.embedFont(await fetchNotoFont(false), { subset: true });
  const cjk = CJK.test(all) ? await pdf.embedFont(await fetchNotoFont(true), { subset: true }) : null;
  for (const p of pages) {
    if (!p.lines.length) continue;
    const page = pdf.getPage(p.pageIndex);
    const mb = page.getMediaBox();
    const kx = mb.width / p.width;
    const ky = mb.height / p.height;
    const keyLatin = page.node.newFontDictionary(latin.name, latin.ref);
    const keyCjk = cjk ? page.node.newFontDictionary(cjk.name, cjk.ref) : null;
    const ops = [pushGraphicsState()];
    for (const l of p.lines) {
      const useCjk = !!(cjk && keyCjk && CJK.test(l.text));
      const font = useCjk ? cjk! : latin;
      const key = useCjk ? keyCjk! : keyLatin;
      const hPt = l.h * ky;
      const wPt = l.w * kx;
      const size = Math.max(1, hPt * 0.72);
      const natural = font.widthOfTextAtSize(l.text, size) || 1;
      const squeeze = Math.min(500, Math.max(10, (wPt / natural) * 100));
      const x = mb.x + l.x * kx;
      const y = mb.y + mb.height - (l.y + l.h) * ky + hPt * 0.22;
      ops.push(
        beginText(),
        setFontAndSize(key, size),
        setTextRenderingMode(TextRenderingMode.Invisible),
        setCharacterSqueeze(squeeze),
        setTextMatrix(1, 0, 0, 1, x, y),
        showText(font.encodeText(l.text)),
        endText(),
      );
    }
    ops.push(popGraphicsState());
    page.pushOperators(...ops);
  }
  return pdf.save();
}
