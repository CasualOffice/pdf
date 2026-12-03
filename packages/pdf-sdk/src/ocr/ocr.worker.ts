// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/// <reference lib="webworker" />
/**
 * OCR worker: PaddleOCR PP-OCRv5 (official PaddlePaddle ONNX exports,
 * Apache-2.0) on onnxruntime-web (MIT). Runs off the main thread so the editor
 * stays responsive. The runtime .wasm ships with the app (offline-capable);
 * the models are fetched once and kept in Cache Storage.
 *
 * Protocol (main ⇄ worker):
 *   → { type: 'init' }                         ← progress* then { type: 'ready' }
 *   → { type: 'page', id, bitmap }             ← { type: 'result', id, width, height, lines }
 *   ← { type: 'error', id?, message }
 */
import * as ort from 'onnxruntime-web/wasm';
import { DET, REC_HEIGHT, ctcCharset, ctcDecode, dbBoxes, detSize, parseDictFromYaml, recWidth, toBgrChw } from './engine';

const HF = 'https://huggingface.co/PaddlePaddle';
export const MODEL_URLS = {
  det: `${HF}/PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx`,
  rec: `${HF}/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.onnx`,
  recYml: `${HF}/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.yml`,
};
const CACHE = 'casual-pdf-ocr-ppocrv5-mobile-v1';

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

let det: ort.InferenceSession | null = null;
let rec: ort.InferenceSession | null = null;
let dict: string[] = [];

/** Fetch with Cache Storage + byte-level progress (first run downloads ~21 MB). */
async function cachedFetch(url: string, onBytes: (n: number, total: number) => void): Promise<ArrayBuffer> {
  const cache = 'caches' in self ? await caches.open(CACHE) : null;
  const hit = await cache?.match(url);
  if (hit) {
    const buf = await hit.arrayBuffer();
    onBytes(buf.byteLength, buf.byteLength);
    return buf;
  }
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('Couldn’t download the text-recognition model. Check your internet connection and try again — it’s only needed once.');
  }
  if (!res.ok || !res.body) throw new Error(`Couldn’t download the text-recognition model (server said ${res.status}). Try again in a moment.`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.byteLength;
    onBytes(got, total);
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.byteLength; }
  await cache?.put(url, new Response(buf.slice().buffer, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
  return buf.buffer;
}

async function init() {
  if (det && rec) return;
  ort.env.logLevel = 'error'; // the converted graphs emit harmless 'unused initializer' warnings
  // Threads need cross-origin isolation; fall back to one thread otherwise.
  ort.env.wasm.numThreads = (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  const loaded: Record<string, number> = {};
  const totals: Record<string, number> = {};
  const report = (k: string) => (n: number, t: number) => {
    loaded[k] = n;
    totals[k] = t || totals[k] || 0;
    const L = Object.values(loaded).reduce((a, b) => a + b, 0);
    const T = Object.values(totals).reduce((a, b) => a + b, 0);
    post({ type: 'progress', stage: 'download', loaded: L, total: T });
  };
  const [detBuf, recBuf, ymlBuf] = await Promise.all([
    cachedFetch(MODEL_URLS.det, report('det')),
    cachedFetch(MODEL_URLS.rec, report('rec')),
    cachedFetch(MODEL_URLS.recYml, () => {}),
  ]);
  dict = parseDictFromYaml(new TextDecoder().decode(ymlBuf));
  if (!dict.length) throw new Error('The OCR dictionary could not be read.');
  // logSeverityLevel 3 = errors only: the native runtime logs its own warnings
  // (e.g. ~30 "unused initializer" lines from the converted graphs) through the
  // SESSION's level, which `ort.env.logLevel` alone doesn't silence.
  const opts: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3, logVerbosityLevel: 0 };
  det = await ort.InferenceSession.create(new Uint8Array(detBuf), opts);
  rec = await ort.InferenceSession.create(new Uint8Array(recBuf), opts);
}

function pixels(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  const c = new OffscreenCanvas(dw, dh);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, dw, dh);
  g.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
  return g.getImageData(0, 0, dw, dh).data;
}

async function recognize(bitmap: ImageBitmap) {
  const W = bitmap.width;
  const H = bitmap.height;
  // 1) Detect text lines on a 960-long-side copy.
  const { dw, dh } = detSize(W, H);
  const detIn = toBgrChw(pixels(bitmap, 0, 0, W, H, dw, dh), dw, dh, DET.mean, DET.std);
  const detOut = await det!.run({ [det!.inputNames[0]]: new ort.Tensor('float32', detIn, [1, 3, dh, dw]) });
  const map = detOut[det!.outputNames[0]];
  const [mh, mw] = [map.dims[2], map.dims[3]];
  const boxes = dbBoxes(map.data as Float32Array, mw, mh);
  const sx = W / mw;
  const sy = H / mh;
  // 2) Recognise each line from the FULL-resolution page.
  const lines: { text: string; score: number; x: number; y: number; w: number; h: number; chars: { c: string; x0: number; x1: number; p: number }[] }[] = [];
  let chars: string[] | null = null;
  for (const b of boxes) {
    const x = b.x0 * sx;
    const y = b.y0 * sy;
    const w = (b.x1 - b.x0) * sx;
    const h = (b.y1 - b.y0) * sy;
    if (w < 4 || h < 4) continue;
    const rw = recWidth(w, h);
    const recIn = toBgrChw(pixels(bitmap, x, y, w, h, rw, REC_HEIGHT), rw, REC_HEIGHT, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
    const out = await rec!.run({ [rec!.inputNames[0]]: new ort.Tensor('float32', recIn, [1, 3, REC_HEIGHT, rw]) });
    const t = out[rec!.outputNames[0]];
    const [T, C] = [t.dims[1], t.dims[2]];
    chars ??= ctcCharset(dict, C);
    const dec = ctcDecode(t.data as Float32Array, T, C, chars);
    // Low-confidence lines are returned too (callers filter): the editable
    // conversion keeps their pixels and flags them for review.
    if (dec.text && dec.score >= 0.3) {
      lines.push({
        text: dec.text, score: dec.score, x, y, w, h,
        // Time step t covers crop x ∈ [t, t+1) · w / T → page pixels.
        chars: dec.chars.map((ch) => ({ c: ch.c, x0: x + (ch.t0 / T) * w, x1: x + ((ch.t1 + 1) / T) * w, p: ch.p })),
      });
    }
  }
  return { width: W, height: H, lines };
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data as { type: string; id?: number; bitmap?: ImageBitmap };
  try {
    if (m.type === 'init') {
      await init();
      post({ type: 'ready' });
    } else if (m.type === 'page' && m.bitmap) {
      await init();
      const r = await recognize(m.bitmap);
      m.bitmap.close();
      post({ type: 'result', id: m.id, ...r });
    }
  } catch (err) {
    post({ type: 'error', id: m.id, message: err instanceof Error ? err.message : String(err) });
  }
};
