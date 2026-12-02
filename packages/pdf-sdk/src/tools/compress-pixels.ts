// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Pixel helpers for Compress PDF: JPEG header sniffing, PNG/TIFF predictor
 * undo, area-average downsampling, a "is this a photo?" heuristic, and a JPEG
 * codec that uses the platform (OffscreenCanvas, in a worker) when available
 * and pure-JS `jpeg-js` (BSD-3-Clause) otherwise (Node tests, old webviews).
 */

export interface JpegInfo { width: number; height: number; components: number; progressive: boolean }

/** Read the SOF marker of a JPEG. Null when the bytes are not a parseable JPEG. */
export function readJpegInfo(b: Uint8Array): JpegInfo | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 9 >= b.length) return null;
      return {
        height: (b[i + 5] << 8) | b[i + 6],
        width: (b[i + 7] << 8) | b[i + 8],
        components: b[i + 9],
        progressive: m === 0xc2 || m === 0xc6 || m === 0xca || m === 0xce,
      };
    }
    if (m === 0xda || m === 0xd9) return null;
    i += 2 + len;
  }
  return null;
}

/** Remove APP1 (EXIF/XMP) segments so platform decoders can't apply an EXIF rotation PDF ignores. */
export function stripJpegApp1(b: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) break;
    const m = b[i + 1];
    if (m === 0xda) break; // start of scan: the rest is entropy-coded data
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m !== 0xe1) out.push(b.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  out.push(b.subarray(i));
  const total = out.reduce((n, p) => n + p.length, 0);
  const res = new Uint8Array(total);
  let o = 0;
  for (const p of out) { res.set(p, o); o += p.length; }
  return res;
}

/** Undo a PNG (≥10) or TIFF (2) predictor on 8-bit samples. Null if the data doesn't fit. */
export function unpredict(data: Uint8Array, predictor: number, colors: number, columns: number, rows: number): Uint8Array | null {
  const rowLen = colors * columns;
  if (predictor <= 1) return data;
  if (predictor === 2) {
    if (data.length < rowLen * rows) return null;
    const out = data.slice(0, rowLen * rows);
    for (let y = 0; y < rows; y++) {
      const r = y * rowLen;
      for (let x = colors; x < rowLen; x++) out[r + x] = (out[r + x] + out[r + x - colors]) & 0xff;
    }
    return out;
  }
  if (predictor < 10) return null;
  if (data.length < (rowLen + 1) * rows) return null;
  const out = new Uint8Array(rowLen * rows);
  for (let y = 0; y < rows; y++) {
    const ft = data[y * (rowLen + 1)];
    const src = y * (rowLen + 1) + 1;
    const dst = y * rowLen;
    const prev = dst - rowLen;
    for (let x = 0; x < rowLen; x++) {
      const raw = data[src + x];
      const a = x >= colors ? out[dst + x - colors] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = y > 0 && x >= colors ? out[prev + x - colors] : 0;
      let v: number;
      switch (ft) {
        case 0: v = raw; break;
        case 1: v = raw + a; break;
        case 2: v = raw + b; break;
        case 3: v = raw + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: return null;
      }
      out[dst + x] = v & 0xff;
    }
  }
  return out;
}

/** Area-average (box) downsample of interleaved 8-bit samples. */
export function downsample(src: Uint8Array, w: number, h: number, ch: number, nw: number, nh: number): Uint8Array {
  if (nw === w && nh === h) return src;
  // Horizontal pass → w' x h, then vertical → w' x h'.
  const tmp = new Float32Array(nw * h * ch);
  const sx = w / nw;
  for (let x = 0; x < nw; x++) {
    const x0 = Math.floor(x * sx);
    const x1 = Math.max(x0 + 1, Math.min(w, Math.floor((x + 1) * sx)));
    const n = x1 - x0;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let c = 0; c < ch; c++) {
        let s = 0;
        for (let k = x0; k < x1; k++) s += src[(row + k) * ch + c];
        tmp[(y * nw + x) * ch + c] = s / n;
      }
    }
  }
  const out = new Uint8Array(nw * nh * ch);
  const sy = h / nh;
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor((y + 1) * sy)));
    const n = y1 - y0;
    for (let x = 0; x < nw; x++) {
      for (let c = 0; c < ch; c++) {
        let s = 0;
        for (let k = y0; k < y1; k++) s += tmp[(k * nw + x) * ch + c];
        out[(y * nw + x) * ch + c] = Math.round(s / n);
      }
    }
  }
  return out;
}

/**
 * Photographic content has many distinct colours; screenshots, charts and
 * line art have few. Only photos get re-encoded as (lossy) JPEG — flat graphics
 * stay lossless so text inside them never rings.
 */
export function looksPhotographic(px: Uint8Array, ch: number): boolean {
  const n = px.length / ch;
  const step = Math.max(1, Math.floor(n / 20000));
  const seen = new Set<number>();
  for (let i = 0; i < n; i += step) {
    const o = i * ch;
    const key = ch === 1 ? px[o] : (px[o] << 16) | (px[o + 1] << 8) | px[o + 2];
    seen.add(key);
    if (seen.size > 600) return true;
  }
  // Grayscale has at most 256 levels: judge it by spread instead.
  return ch === 1 && seen.size > 160;
}

export function toRgba(px: Uint8Array, ch: number, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, j = 0; i < w * h; i++, j += ch) {
    const r = px[j], g = ch === 1 ? r : px[j + 1], b = ch === 1 ? r : px[j + 2];
    out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = 255;
  }
  return out;
}

export function fromRgba(rgba: Uint8Array | Uint8ClampedArray, ch: number): Uint8Array {
  const n = rgba.length / 4;
  const out = new Uint8Array(n * ch);
  for (let i = 0; i < n; i++) {
    out[i * ch] = rgba[i * 4];
    if (ch === 3) { out[i * 3 + 1] = rgba[i * 4 + 1]; out[i * 3 + 2] = rgba[i * 4 + 2]; }
  }
  return out;
}

export interface JpegCodec {
  /** Decode to RGBA; dimensions must equal the JPEG's SOF dimensions. */
  decode(bytes: Uint8Array): Promise<{ width: number; height: number; rgba: Uint8Array | Uint8ClampedArray }>;
  /** Encode opaque RGBA as a baseline 3-component JPEG. quality ∈ (0,1]. */
  encode(rgba: Uint8ClampedArray, width: number, height: number, quality: number): Promise<Uint8Array>;
}

type JpegJs = typeof import('jpeg-js');
let jpegJs: Promise<JpegJs> | null = null;
const loadJpegJs = () => (jpegJs ??= import('jpeg-js').then((m) => ((m as unknown as { default?: JpegJs }).default ?? m) as JpegJs));

export const jsCodec: JpegCodec = {
  async decode(bytes) {
    const j = await loadJpegJs();
    const r = j.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 400, maxMemoryUsageInMB: 2048 });
    return { width: r.width, height: r.height, rgba: r.data };
  },
  async encode(rgba, width, height, quality) {
    const j = await loadJpegJs();
    const g = globalThis as unknown as { Buffer?: unknown };
    // jpeg-js returns Buffer.from(...) under CommonJS; give it a tiny shim in browsers.
    const shim = typeof g.Buffer === 'undefined';
    if (shim) g.Buffer = { from: (a: ArrayLike<number>) => Uint8Array.from(a), alloc: (n: number) => new Uint8Array(n) };
    try {
      const r = j.encode({ data: rgba, width, height }, Math.round(quality * 100));
      return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    } finally {
      if (shim) delete g.Buffer;
    }
  },
};

const hasCanvas = () => typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function';

export const platformCodec: JpegCodec = {
  async decode(bytes) {
    const info = readJpegInfo(bytes);
    try {
      const bmp = await createImageBitmap(new Blob([stripJpegApp1(bytes).slice().buffer as ArrayBuffer], { type: 'image/jpeg' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      if (!info || bmp.width !== info.width || bmp.height !== info.height) { bmp.close(); throw new Error('dims'); }
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      const d = ctx.getImageData(0, 0, c.width, c.height);
      return { width: d.width, height: d.height, rgba: d.data };
    } catch {
      return jsCodec.decode(bytes);
    }
  },
  async encode(rgba, width, height, quality) {
    try {
      const c = new OffscreenCanvas(width, height);
      const ctx = c.getContext('2d')!;
      ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
      const blob = await c.convertToBlob({ type: 'image/jpeg', quality });
      const out = new Uint8Array(await blob.arrayBuffer());
      if (out[0] === 0xff && out[1] === 0xd8) return out;
    } catch { /* fall through */ }
    return jsCodec.encode(rgba, width, height, quality);
  },
};

export const defaultCodec = (): JpegCodec => (hasCanvas() ? platformCodec : jsCodec);
