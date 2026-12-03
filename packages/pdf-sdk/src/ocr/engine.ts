// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * PaddleOCR (PP-OCRv5) pipeline math — pure functions, no DOM / ONNX, so they
 * are unit-tested in Node. The worker (`ocr.worker.ts`) feeds them tensors.
 *
 * Mirrors the official model configs (PaddlePaddle/PP-OCRv5_mobile_*_onnx
 * inference.yml): detection = DBNet (BGR, ImageNet mean/std, long side 960,
 * multiple of 32; DBPostProcess thresh 0.3 / box_thresh 0.6 / unclip 1.5);
 * recognition = 48 px tall BGR crops normalised to [-1, 1], CTC greedy decode
 * over the model's own character dictionary.
 */

export const DET = {
  limitSide: 960,
  thresh: 0.3,
  boxThresh: 0.6,
  unclipRatio: 1.5,
  minSize: 3,
  mean: [0.485, 0.456, 0.406] as const,
  std: [0.229, 0.224, 0.225] as const,
};
export const REC_HEIGHT = 48;
export const REC_MAX_WIDTH = 3200;

/** Target size for the detector: long side → 960, both sides multiples of 32. */
export function detSize(w: number, h: number, limit = DET.limitSide): { dw: number; dh: number } {
  const ratio = limit / Math.max(w, h);
  const dw = Math.max(32, Math.round((w * ratio) / 32) * 32);
  const dh = Math.max(32, Math.round((h * ratio) / 32) * 32);
  return { dw, dh };
}

/**
 * RGBA pixels → CHW float tensor in **BGR** channel order (the models were
 * trained on cv2 BGR images): (x/255 − mean[c]) / std[c].
 */
export function toBgrChw(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, mean: readonly number[], std: readonly number[]): Float32Array {
  const plane = w * h;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    const r = rgba[i * 4] / 255;
    const g = rgba[i * 4 + 1] / 255;
    const b = rgba[i * 4 + 2] / 255;
    out[i] = (b - mean[0]) / std[0];
    out[plane + i] = (g - mean[1]) / std[1];
    out[2 * plane + i] = (r - mean[2]) / std[2];
  }
  return out;
}

export interface Box { x0: number; y0: number; x1: number; y1: number; score: number }

/**
 * DB post-process: threshold the probability map, take 4-connected components,
 * score each by its mean probability, and "unclip" (grow the box by
 * area × ratio / perimeter, as DBPostProcess does) — axis-aligned, which suits
 * document scans. Coordinates are in map pixels.
 */
export function dbBoxes(prob: Float32Array, w: number, h: number, opts: Partial<typeof DET> = {}): Box[] {
  const thresh = opts.thresh ?? DET.thresh;
  const boxThresh = opts.boxThresh ?? DET.boxThresh;
  const unclip = opts.unclipRatio ?? DET.unclipRatio;
  const minSize = opts.minSize ?? DET.minSize;
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const boxes: Box[] = [];
  let next = 1;
  for (let start = 0; start < w * h; start++) {
    if (label[start] || prob[start] <= thresh) continue;
    let sp = 0;
    stack[sp++] = start;
    label[start] = next;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, sum = 0, n = 0;
    while (sp) {
      const p = stack[--sp];
      const x = p % w;
      const y = (p - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      sum += prob[p];
      n++;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (const q of nb) {
        if (q >= 0 && !label[q] && prob[q] > thresh) {
          label[q] = next;
          stack[sp++] = q;
        }
      }
    }
    next++;
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (Math.min(bw, bh) < minSize) continue;
    const score = sum / n;
    if (score < boxThresh) continue;
    const d = (bw * bh * unclip) / (2 * (bw + bh));
    boxes.push({
      x0: Math.max(0, x0 - d),
      y0: Math.max(0, y0 - d),
      x1: Math.min(w, x1 + 1 + d),
      y1: Math.min(h, y1 + 1 + d),
      score,
    });
  }
  // Reading order: top-to-bottom, then left-to-right within a line band.
  return boxes.sort((a, b) => (Math.abs(a.y0 - b.y0) < Math.min(a.y1 - a.y0, b.y1 - b.y0) / 2 ? a.x0 - b.x0 : a.y0 - b.y0));
}

/** Width of a recognition crop: keep aspect at 48 px tall (bounded). */
export function recWidth(cropW: number, cropH: number): number {
  return Math.max(16, Math.min(REC_MAX_WIDTH, Math.ceil((REC_HEIGHT * cropW) / Math.max(1, cropH))));
}

/** One emitted character: its CTC time steps [t0, t1] (inclusive) and probability. */
export interface CtcChar { c: string; t0: number; t1: number; p: number }

/**
 * Greedy CTC decode of a [T, C] probability matrix: argmax per step, collapse
 * repeats, drop blank (index 0). `chars[0]` must be the blank placeholder.
 * Score = mean max-probability of the emitted characters. `chars` (out) lists
 * every emitted character with the time steps it spans — the recognition crop
 * is laid out left-to-right over T steps, so step t ↔ crop x ≈ (t + 0.5) / T —
 * aligned with `text` (leading / trailing spaces trimmed from both).
 */
export function ctcDecode(probs: Float32Array, T: number, C: number, chars: string[]): { text: string; score: number; chars: CtcChar[] } {
  const out: CtcChar[] = [];
  let prev = -1;
  for (let t = 0; t < T; t++) {
    let best = 0;
    let bestP = -Infinity;
    const row = t * C;
    for (let c = 0; c < C; c++) {
      const v = probs[row + c];
      if (v > bestP) { bestP = v; best = c; }
    }
    if (best !== 0 && best === prev && out.length) {
      const last = out[out.length - 1];
      last.t1 = t;
      if (bestP > last.p) last.p = bestP;
    } else if (best !== 0) out.push({ c: chars[best] ?? '', t0: t, t1: t, p: bestP });
    prev = best;
  }
  let a = 0;
  let b = out.length;
  while (a < b && /^\s*$/.test(out[a].c)) a++;
  while (b > a && /^\s*$/.test(out[b - 1].c)) b--;
  const kept = out.slice(a, b).filter((ch) => ch.c !== '');
  const sum = kept.reduce((s, ch) => s + ch.p, 0);
  return { text: kept.map((ch) => ch.c).join(''), score: kept.length ? sum / kept.length : 0, chars: kept };
}

/** One YAML scalar from a block-list line (plain, 'single' or "double" quoted). */
function yamlScalar(raw: string): string {
  const v = raw;
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  return v;
}

/**
 * The recognition dictionary from the model's inference.yml
 * (`PostProcess.character_dict` block list). Returned WITHOUT blank/space.
 */
export function parseDictFromYaml(yml: string): string[] {
  const lines = yml.split(/\r?\n/);
  const out: string[] = [];
  let inDict = false;
  for (const line of lines) {
    if (!inDict) {
      if (/^\s*character_dict:\s*$/.test(line)) inDict = true;
      continue;
    }
    const m = /^(\s*)- (.*)$/.exec(line);
    if (!m) {
      if (line.trim() === '') continue;
      break; // next key — end of the list
    }
    out.push(yamlScalar(m[2]));
  }
  return out;
}

/**
 * Full CTC charset for a model whose output has `C` classes: blank + dict, plus
 * a trailing space when the model has room for it (PaddleOCR's use_space_char).
 */
export function ctcCharset(dict: string[], C: number): string[] {
  const chars = ['', ...dict];
  if (C === dict.length + 2) chars.push(' ');
  return chars;
}
