// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Batch step engines: `options → engine call` for every tool that supports batch
 * processing. Each one takes ONE PDF and returns its output file(s). The engines
 * themselves are the same pure functions the single-document tool panels use.
 *
 * `WORKER_STEPS` run inside `batch.worker.ts` (pdf-lib / lopdf-wasm only, no DOM);
 * the rest (OCR, PDF → images, images → PDF) need a page renderer or image
 * decoding and run on the calling thread — they already off-load their heavy
 * work (OCR has its own worker).
 */
import { BatchError, abortError, runChain, type StepReport, type BatchInput, type BatchOptions, type BatchOutput, type ChainResult, type ChainStep, type StepContext } from './batch.ts';

/** Steps that can run inside the batch worker. */
export const WORKER_STEPS = new Set(['compress', 'rotate', 'page-numbers', 'watermark', 'flatten', 'protect', 'unlock', 'properties', 'split']);

const str = (o: BatchOptions, k: string, d: string) => (typeof o[k] === 'string' && o[k] !== '' ? (o[k] as string) : d);
const num = (o: BatchOptions, k: string, d: number) => {
  const v = typeof o[k] === 'number' ? (o[k] as number) : typeof o[k] === 'string' && o[k] !== '' ? Number(o[k]) : NaN;
  return Number.isFinite(v) ? v : d;
};
const bool = (o: BatchOptions, k: string, d: boolean) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : d);
const check = (s: AbortSignal) => { if (s.aborted) throw abortError(); };

/** Cheap page count from the bytes (pdf-lib; encrypted files count fine). */
export async function countPdfPages(bytes: Uint8Array): Promise<number | undefined> {
  try {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    return doc.getPageCount();
  } catch {
    return undefined;
  }
}

/** True when the bytes look encrypted (trailer /Encrypt). Fast, no parse. */
export function looksEncrypted(bytes: Uint8Array): boolean {
  // The trailer (and xref stream dict) sit near the end; scan the last 64 KB, then
  // the whole file for small inputs.
  const tail = bytes.subarray(Math.max(0, bytes.length - 65536));
  const s = new TextDecoder('latin1').decode(tail);
  if (/\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(s)) return true;
  if (bytes.length <= 65536) return false;
  return /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 4 * 1024 * 1024))));
}

const pagesWord = (n: number) => `${n} page${n === 1 ? '' : 's'}`;
const pdfOut = (name: string, bytes: Uint8Array): BatchOutput => ({ name, ext: 'pdf', bytes });

export interface StepEnv {
  /** Running inside the batch worker (call engines directly, not their own workers). */
  inWorker: boolean;
  /** What the step did, in a few words, for the per-file summary
   *  ("already optimised", "added to 2 pages"). */
  notes: string[];
}

/** Run ONE step on ONE PDF. */
export async function runBatchStep(input: BatchInput, step: ChainStep, ctx: StepContext, env: StepEnv): Promise<BatchOutput[]> {
  const o = step.options;
  const { signal } = ctx;
  check(signal);
  switch (step.id) {
    case 'compress': {
      const mod = await import('./compress.ts');
      const level = str(o, 'level', 'recommended') as 'extreme' | 'recommended' | 'less';
      const onProgress = (p: { fraction: number }) => ctx.onProgress(p.fraction);
      const r = env.inWorker
        ? await mod.compressPdf(input.bytes, { level, signal, onProgress })
        : await mod.compressPdfInWorker(input.bytes, { level, signal, onProgress });
      env.notes.push(r.improved ? `saved ${Math.max(1, Math.round((1 - r.size / r.originalSize) * 100))}%` : 'already optimised');
      return [pdfOut(input.name, r.bytes)];
    }
    case 'rotate': {
      const { rotatePages } = await import('./rotate.ts');
      const r = await rotatePages(input.bytes, { delta: num(o, 'angle', 90), filter: str(o, 'filter', 'all') as never });
      env.notes.push(r.rotated.length ? `rotated ${pagesWord(r.rotated.length)}` : 'no pages matched');
      return [pdfOut(input.name, r.bytes)];
    }
    case 'page-numbers': {
      const { addPageNumbers } = await import('../page-furniture.ts');
      const r = await addPageNumbers(input.bytes, {
        position: str(o, 'position', 'bottom-center') as never,
        format: str(o, 'format', '{n}'),
        firstNumber: num(o, 'firstNumber', 1),
        skipFirst: num(o, 'skipFirst', 0),
        fontSize: num(o, 'fontSize', 11),
      });
      env.notes.push(`added to ${pagesWord(r.numbered)}`);
      return [pdfOut(input.name, r.bytes)];
    }
    case 'watermark': {
      const text = str(o, 'text', '').trim();
      if (!text) throw new BatchError('Enter the watermark text.');
      const { addWatermark } = await import('../page-furniture.ts');
      const { loadPdf } = await import('./pageedit-util.ts');
      await loadPdf(input.bytes); // plain-language error for damaged/encrypted input
      const bytes = await addWatermark(input.bytes, {
        text,
        opacity: Math.min(1, Math.max(0.05, num(o, 'opacity', 30) / 100)),
        fontSize: num(o, 'fontSize', 60),
        rotation: num(o, 'rotation', 45),
        color: str(o, 'color', '#808080'),
      });
      env.notes.push('added');
      return [pdfOut(input.name, bytes)];
    }
    case 'flatten': {
      const { flattenPdf } = await import('./flatten.ts');
      const r = await flattenPdf(input.bytes, { forms: bool(o, 'forms', true), annotations: bool(o, 'annotations', true) });
      env.notes.push(r.fields + r.annotations ? `${r.fields + r.annotations} items flattened` : 'nothing to flatten');
      return [pdfOut(input.name, r.bytes)];
    }
    case 'protect': {
      const password = str(o, 'password', '');
      if (!password) throw new BatchError('Enter a password to protect the files.');
      const { protectPdf } = await import('./security.ts');
      const bytes = await protectPdf(input.bytes, {
        openPassword: password,
        allow: { print: bool(o, 'allowPrint', true), copy: bool(o, 'allowCopy', true), modify: bool(o, 'allowModify', true), annotate: bool(o, 'allowModify', true) },
      });
      env.notes.push('password added');
      return [pdfOut(input.name, bytes)];
    }
    case 'unlock': {
      // Inputs are decrypted before the chain starts (see `prepareInput`); a file
      // reaching here unencrypted passes through unchanged.
      env.notes.push('output has no password');
      if (!looksEncrypted(input.bytes)) return [pdfOut(input.name, input.bytes)];
      const { unlockPdf } = await import('./security.ts');
      return [pdfOut(input.name, await unlockPdf(input.bytes, str(o, 'password', '')))];
    }
    case 'properties': {
      const { cleanDocument } = await import('./sanitize.ts');
      const r = await cleanDocument(input.bytes, {
        remove: {
          metadata: bool(o, 'metadata', true),
          javascript: bool(o, 'javascript', true),
          embeddedFiles: bool(o, 'embeddedFiles', false),
          thumbnails: bool(o, 'thumbnails', true),
          comments: bool(o, 'comments', false),
        },
      });
      const removed = Object.values(r.removed).reduce((a, n) => a + n, 0);
      env.notes.push(removed ? `${removed} hidden items removed` : 'nothing hidden found');
      return [pdfOut(input.name, r.bytes)];
    }
    case 'split': {
      const { planSplit, splitPdf, everyNPages } = await import('./split.ts');
      const pages = await countPdfPages(input.bytes);
      if (!pages) throw new BatchError('This file couldn’t be read as a PDF. It may be damaged.');
      const mode = str(o, 'mode', 'each');
      const n = Math.max(1, Math.floor(num(o, 'n', 1)));
      const plan = planSplit(mode === 'every' ? { kind: 'every', n } : { kind: 'each' }, pages, input.name);
      const ranges = mode === 'every' ? everyNPages(pages, n) : everyNPages(pages, 1);
      const outs = await splitPdf(input.bytes, plan, { signal, onProgress: (p) => ctx.onProgress(p.done / Math.max(1, p.total)) });
      env.notes.push(`${outs.length} files`);
      return outs.map((f, i) => {
        const r = ranges[i];
        const part = r ? (r.from === r.to ? `p${r.from}` : `p${r.from}-${r.to}`) : `part${i + 1}`;
        return { name: input.name, ext: 'pdf', bytes: f.bytes, part, pages: f.pageCount };
      });
    }
    case 'pdf-to-images': {
      const { renderPagesToImages } = await import('./pdf-to-images.ts');
      const pages = await countPdfPages(input.bytes);
      if (!pages) throw new BatchError('This file couldn’t be read as a PDF. It may be damaged.');
      const format = str(o, 'format', 'jpg') as 'jpg' | 'png';
      const out: BatchOutput[] = [];
      await renderPagesToImages(
        input.bytes,
        {
          pages: Array.from({ length: pages }, (_, i) => i),
          format,
          quality: str(o, 'quality', 'normal') as 'normal' | 'high',
          baseName: input.name,
          each: async (_name, blob, page) => { out.push({ name: input.name, ext: format, bytes: new Uint8Array(await blob.arrayBuffer()), part: `page-${String(page).padStart(String(pages).length, '0')}` }); },
        },
        { signal, onProgress: (p) => ctx.onProgress(p.done / Math.max(1, p.total)) },
      );
      env.notes.push(`${out.length} images`);
      return out;
    }
    case 'ocr': {
      const { extractPageText } = await import('../extract.ts');
      const pages = await countPdfPages(input.bytes);
      if (!pages) throw new BatchError('This file couldn’t be read as a PDF. It may be damaged.');
      const onlyScanned = bool(o, 'onlyScanned', true);
      const todo: number[] = [];
      for (let i = 0; i < pages; i++) {
        check(signal);
        if (!onlyScanned) { todo.push(i); continue; }
        let text = '';
        try { text = (await extractPageText(input.bytes, i)).text; } catch { /* treat as no text */ }
        if (text.replace(/\s+/g, '').length < 20) todo.push(i);
      }
      if (todo.length === 0) {
        env.notes.push('already searchable');
        return [pdfOut(input.name, input.bytes)];
      }
      const { recognizePages, addTextLayer } = await import('../ocr/index.ts');
      const { renderPageImage } = await import('../textedit-pdfium.ts');
      const results = await recognizePages(todo, (i) => renderPageImage(input.bytes, i, 1600), {
        signal,
        onProgress: (p) => { if (p.stage === 'recognize') ctx.onProgress(p.total ? p.done / p.total : 0, 'Recognizing text'); else ctx.onProgress(0, 'Downloading the text-recognition model (first time only)'); },
      });
      env.notes.push(`text added to ${pagesWord(todo.length)}`);
      return [pdfOut(input.name, await addTextLayer(input.bytes, results))];
    }
    default:
      throw new BatchError(`“${step.id}” can’t be used in a batch.`);
  }
}

/** Combine steps: many inputs → one output (Merge PDFs, Images → PDF). */
export const COMBINE_STEPS = new Set(['merge', 'images-to-pdf']);

export async function runCombineStep(inputs: BatchInput[], step: ChainStep, ctx: StepContext & { name: string }): Promise<{ outputs: BatchOutput[]; failed: { index: number; reason: string }[] }> {
  const o = step.options;
  const failed: { index: number; reason: string }[] = [];
  if (step.id === 'merge') {
    const { PDFDocument } = await import('pdf-lib');
    const { assemblePdf } = await import('./preserve.ts');
    // Forms, bookmarks, attachments, tags… of every file are kept (preserve.ts).
    const sources: Awaited<ReturnType<typeof PDFDocument.load>>[] = [];
    for (let i = 0; i < inputs.length; i++) {
      check(ctx.signal);
      ctx.onProgress(i / inputs.length, inputs[i]!.name);
      try {
        const src = await PDFDocument.load(inputs[i]!.bytes, { updateMetadata: false });
        if (!src.getPageCount()) throw new Error('no pages');
        sources.push(src);
      } catch (e) {
        failed.push({ index: i, reason: /encrypt/i.test(String((e as Error)?.message)) ? 'This PDF is password-protected. Add its password, then run again.' : 'This file couldn’t be read as a PDF. It may be damaged.' });
        continue;
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    if (sources.length === 0) throw new BatchError('None of the files could be read, so there was nothing to merge.');
    const picks = sources.flatMap((d, source) => d.getPageIndices().map((page) => ({ source, page })));
    const { doc: out } = await assemblePdf(sources, picks);
    out.setProducer('Casual PDF');
    const bytes = await out.save({ useObjectStreams: true, updateFieldAppearances: false });
    return { outputs: [{ name: ctx.name, ext: 'pdf', bytes, pages: out.getPageCount() }], failed };
  }
  if (step.id === 'images-to-pdf') {
    const { prepareImage, imagesToPdf } = await import('./images-to-pdf.ts');
    const layout = {
      pageSize: str(o, 'pageSize', 'fit') as 'fit' | 'auto' | 'a4' | 'letter',
      orientation: str(o, 'orientation', 'auto') as 'portrait' | 'landscape' | 'auto',
      margin: str(o, 'margin', 'none') as 'none' | 'small' | 'big',
    };
    const prepared: { image: Awaited<ReturnType<typeof prepareImage>>; rotation: 0; index: number }[] = [];
    for (let i = 0; i < inputs.length; i++) {
      check(ctx.signal);
      try {
        const inp = inputs[i]!;
        prepared.push({ image: await prepareImage(new Blob([inp.bytes.slice().buffer as ArrayBuffer], { type: inp.mime || '' }), inp.name), rotation: 0, index: i });
      } catch (e) {
        failed.push({ index: i, reason: e instanceof Error && e.message ? e.message : 'This image can’t be read.' });
      }
      ctx.onProgress((i + 1) / inputs.length / 2);
    }
    if (prepared.length === 0) throw new BatchError('None of the images could be read.');
    if (bool(o, 'onePerImage', false)) {
      const outputs: BatchOutput[] = [];
      for (const p of prepared) {
        check(ctx.signal);
        outputs.push({ name: inputs[p.index]!.name, ext: 'pdf', bytes: await imagesToPdf([p], layout, { signal: ctx.signal }), pages: 1 });
      }
      return { outputs, failed };
    }
    const bytes = await imagesToPdf(prepared, layout, { signal: ctx.signal, onProgress: (d, t) => ctx.onProgress(0.5 + d / Math.max(1, t) / 2) });
    return { outputs: [{ name: ctx.name, ext: 'pdf', bytes, pages: prepared.length }], failed };
  }
  throw new BatchError(`“${step.id}” can’t combine files.`);
}

/**
 * Decrypt an encrypted input before the chain (every engine needs plain bytes).
 * `password` = the file's own password (or the Unlock step's); restriction-only
 * files open with ''. Returns the plain bytes + a note, or throws a plain error.
 */
export async function prepareInput(bytes: Uint8Array, password: string): Promise<{ bytes: Uint8Array; note?: string }> {
  if (!looksEncrypted(bytes)) return { bytes };
  const { unlockPdf, pdfSecurity, SecurityError } = await import('./security.ts');
  let kind: Awaited<ReturnType<typeof pdfSecurity>>;
  try { kind = await pdfSecurity(bytes); } catch { return { bytes }; } // let the steps report the real problem
  if (kind === 'none') return { bytes };
  try {
    const plain = await unlockPdf(bytes, kind === 'password' ? password : '');
    return { bytes: plain, note: kind === 'password' ? 'Opened with its password; the output has no password unless you add Protect.' : 'Had printing/copying restrictions; the output has none unless you add Protect.' };
  } catch (e) {
    if (e instanceof SecurityError && (e.code === 'PASSWORD_REQUIRED' || e.code === 'WRONG_PASSWORD')) {
      throw new BatchError(password ? 'The password for this PDF didn’t work. Check it and run again.' : 'This PDF needs its password. Enter it in the file list, then run again.');
    }
    throw e;
  }
}

/** Full per-file pipeline: decrypt → chain → count pages of PDF outputs. */
export async function processFile(
  input: BatchInput & { password?: string },
  steps: ChainStep[],
  ctx: { signal: AbortSignal; onProgress?(fraction: number, label?: string): void },
  inWorker: boolean,
): Promise<ChainResult> {
  const notes: string[] = [];
  const unlockPw = steps.find((s) => s.id === 'unlock')?.options.password;
  const prep = await prepareInput(input.bytes, input.password || (typeof unlockPw === 'string' ? unlockPw : ''));
  if (prep.note && !steps.some((s) => s.id === 'unlock' || s.id === 'protect')) notes.push(prep.note);
  // Per-step report: what each step did + how it changed the size (summed over
  // every PDF it processed, e.g. each part after a Split).
  const report: StepReport[] = steps.map((s) => ({ id: s.id, notes: [], bytesIn: 0, bytesOut: 0 }));
  const r = await runChain({ name: input.name, bytes: prep.bytes }, steps, async (i, s, c) => {
    const k = steps.indexOf(s);
    const env: StepEnv = { inWorker, notes: [] };
    const out = await runBatchStep(i, s, c, env);
    const rep = report[k];
    if (rep) {
      rep.bytesIn += i.bytes.length;
      rep.bytesOut += out.reduce((a, o) => a + o.bytes.length, 0);
      for (const n of env.notes) if (!rep.notes.includes(n)) rep.notes.push(n);
    }
    return out;
  }, { ...ctx, notes });
  r.steps = report;
  for (const o of r.outputs) if (o.ext === 'pdf' && o.pages === undefined) o.pages = await countPdfPages(o.bytes);
  return r;
}

// ── Worker transport ─────────────────────────────────────────────────────────

export class WorkerUnavailableError extends Error {
  constructor() { super('worker unavailable'); this.name = 'WorkerUnavailableError'; }
}

/**
 * Run `processFile` inside a fresh batch worker (one per file: its memory is
 * released when it ends; cancel terminates it immediately). Rejects with
 * `WorkerUnavailableError` if the worker can't start, so the caller can fall back.
 */
export function processFileInWorker(
  input: BatchInput & { password?: string },
  steps: ChainStep[],
  ctx: { signal: AbortSignal; onProgress?(fraction: number, label?: string): void },
): Promise<ChainResult> {
  if (typeof Worker === 'undefined') return Promise.reject(new WorkerUnavailableError());
  return new Promise<ChainResult>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./batch.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      reject(new WorkerUnavailableError());
      return;
    }
    let started = false;
    const finish = () => { ctx.signal.removeEventListener('abort', onAbort); worker.terminate(); };
    const onAbort = () => { finish(); reject(abortError()); };
    if (ctx.signal.aborted) { onAbort(); return; }
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data;
      started = true;
      if (m.type === 'ready') return;
      if (m.type === 'progress') ctx.onProgress?.(m.fraction, m.label);
      else if (m.type === 'result') { finish(); resolve(m.result); }
      else if (m.type === 'error') {
        finish();
        const err = m.name === 'BatchError' ? new BatchError(m.message) : new Error(m.message);
        if (m.name === 'AbortError') err.name = 'AbortError';
        reject(err);
      }
    };
    worker.onerror = (ev) => {
      ev.preventDefault?.();
      finish();
      reject(started ? new Error('Processing stopped unexpectedly.') : new WorkerUnavailableError());
    };
    const copy = input.bytes.slice();
    worker.postMessage({ input: { name: input.name, bytes: copy, password: input.password ?? '' }, steps }, [copy.buffer]);
  });
}
