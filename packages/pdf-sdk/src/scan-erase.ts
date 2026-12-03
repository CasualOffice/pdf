// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * Erase a line of text from a scanned page image, cleanly — and read back how
 * it looked (ink colour, weight, serif / sans, ink box) so the replacement can
 * match it. Pure (RGBA in, RGBA out); unit-tested in Node
 * (tools/render-parity/verify-scan-erase.test.ts).
 *
 * ORIGIN: a TypeScript port of the approach in the author's own "Melp Image
 * Translate" (Rust, `crates/image-translation-render/src/{mask,erase}.rs` and
 * `image-translation-pipeline/src/stages.rs`), reused with permission:
 *
 *  1. **Ink, not a box.** A flat model from the box's outer ring gives every
 *     pixel a colour distance from its background; a local background FIELD is
 *     then estimated from tiles (half a line high, 3–16 px) of the clean pixels,
 *     and ink is classified by hysteresis on the distance to that field —
 *     seeds above a high threshold, grown 8-connected through pixels above a low
 *     one — with both thresholds between the region's noise (median distance)
 *     and its glyph contrast (98th percentile). Too little contrast, or an
 *     implausible ink fraction, refuses ink-only and falls back to filling the
 *     whole box from the field (the "envelope" fallback).
 *  2. **Rewrite only ink (+ a small halo)** from the field, bilinearly
 *     interpolated between tile centres (no block seams); every other pixel keeps
 *     its original value, so paper texture and colour survive.
 *  3. **Grain.** If the clean pixels' residual against the field is noisy
 *     (σ > 1.5), matching deterministic noise is added to the filled pixels so
 *     the patch doesn't read as a smooth hole.
 *  4. **Style read-back.** Foreground colour = median of the strong ink (≥ half
 *     the peak distance); weight from stroke thickness (median horizontal ink
 *     run / line size ≥ 0.14 → bold, only ≥ 16 px where it's measurable); serif
 *     vs sans from the feet: serif glyphs widen at the baseline, so the median
 *     ink run on the bottom rows is much wider than the stem.
 *  Learned inpainting (MI-GAN) is deliberately not used.
 */

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface PxBox { x: number; y: number; w: number; h: number }

export interface EraseResult {
  /** The erased crop (RGBA, `box.w × box.h`). */
  patch: Uint8ClampedArray;
  /** The crop, clamped to the image (pixels). */
  box: PxBox;
  /** Ink was classified (false → the whole box was filled from the field). */
  inkOnly: boolean;
  /** Tight box of the strong ink, image pixels (end-exclusive), or null. */
  inkBox: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Ink colour. */
  fg: [number, number, number];
  /** Median background colour. */
  bg: [number, number, number];
  /** Median stroke width (px) of the strong ink, 0 when unmeasurable. */
  stemPx: number;
  /** Median stroke width / line size. */
  strokeRatio: number;
  bold: boolean;
  serif: boolean;
  /** Pixels rewritten. */
  written: number;
  /** Strong-ink mask of the crop (`box.w × box.h`, 1 = ink) — for word splits / slant. */
  strong: Uint8Array;
  /** Ink mask of the crop (hysteresis ink, or the strong ink when ink-only was refused). */
  inkMask: Uint8Array;
  /** Pixels rewritten, as a crop mask (1 = rewritten). */
  writeMask: Uint8Array;
}

const MIN_INK_CONTRAST = 24;
export const BOLD_STROKE_RATIO = 0.14;
export const MIN_BOLD_SIZE_PX = 16;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
function median(a: number[]): number {
  if (!a.length) return 0;
  const s = a.slice().sort((p, q) => p - q);
  return s[s.length >> 1];
}
function quantile(a: Float32Array | number[], q: number): number {
  const s = Array.from(a).sort((p, r) => p - r);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))] : 0;
}

/** Deterministic noise (SplitMix32-ish), ~N(0,1) via the sum of 4 uniforms. */
function noise(seed: number): () => number {
  let s = seed >>> 0 || 0x9e3779b9;
  const u = () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
  };
  return () => (u() + u() + u() + u() - 2) * 1.732;
}

/**
 * Erase the text inside `box` of `img`. `lineHeightPx` is the text's line size
 * (≈ font size) in image pixels — it sets the tile and halo scales.
 */
export function eraseText(img: RgbaImage, box: PxBox, lineHeightPx: number): EraseResult {
  const x0 = clamp(Math.floor(box.x), 0, img.width - 1);
  const y0 = clamp(Math.floor(box.y), 0, img.height - 1);
  const x1 = clamp(Math.ceil(box.x + box.w), x0 + 1, img.width);
  const y1 = clamp(Math.ceil(box.y + box.h), y0 + 1, img.height);
  const W = x1 - x0;
  const H = y1 - y0;
  const N = W * H;
  const src = new Uint8ClampedArray(N * 4);
  for (let y = 0; y < H; y++) src.set(img.data.subarray(((y0 + y) * img.width + x0) * 4, ((y0 + y) * img.width + x1) * 4), y * W * 4);
  const px = (i: number, c: number) => src[i * 4 + c];

  // ── 1. Flat model from the crop's outer ring (callers pad the box, so the ring is page).
  const ring: number[][] = [[], [], []];
  const rw = Math.max(1, Math.round(Math.min(W, H) * 0.08));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (x >= rw && x < W - rw && y >= rw && y < H - rw) continue;
    const i = y * W + x;
    for (let c = 0; c < 3; c++) ring[c].push(px(i, c));
  }
  const flat: [number, number, number] = [median(ring[0]), median(ring[1]), median(ring[2])];
  const dist = (i: number, f: ArrayLike<number>, fo = 0) =>
    Math.max(Math.abs(px(i, 0) - f[fo]), Math.abs(px(i, 1) - f[fo + 1]), Math.abs(px(i, 2) - f[fo + 2]));

  // ── 2. Tile field of clean pixels, bilinear between tile centres.
  const tile = clamp(Math.round(lineHeightPx * 0.5), 3, 16);
  const TX = Math.ceil(W / tile);
  const TY = Math.ceil(H / tile);
  const buildField = (clean: (i: number) => boolean): Float32Array => {
    const t = new Float32Array(TX * TY * 3);
    const have = new Uint8Array(TX * TY);
    for (let ty = 0; ty < TY; ty++) for (let tx = 0; tx < TX; tx++) {
      const ch: number[][] = [[], [], []];
      for (let y = ty * tile; y < Math.min(H, (ty + 1) * tile); y++) for (let x = tx * tile; x < Math.min(W, (tx + 1) * tile); x++) {
        const i = y * W + x;
        if (!clean(i)) continue;
        for (let c = 0; c < 3; c++) ch[c].push(px(i, c));
      }
      if (ch[0].length >= 6) {
        const k = (ty * TX + tx) * 3;
        for (let c = 0; c < 3; c++) t[k + c] = median(ch[c]);
        have[ty * TX + tx] = 1;
      }
    }
    // Tiles without enough clean samples borrow from estimated neighbours.
    for (let pass = 0; pass < TX + TY; pass++) {
      let missing = 0;
      for (let ty = 0; ty < TY; ty++) for (let tx = 0; tx < TX; tx++) {
        if (have[ty * TX + tx]) continue;
        const acc = [0, 0, 0];
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const ax = tx + dx, ay = ty + dy;
          if (ax < 0 || ay < 0 || ax >= TX || ay >= TY || have[ay * TX + ax] !== 1) continue;
          for (let c = 0; c < 3; c++) acc[c] += t[(ay * TX + ax) * 3 + c];
          n++;
        }
        if (n) { for (let c = 0; c < 3; c++) t[(ty * TX + tx) * 3 + c] = acc[c] / n; have[ty * TX + tx] = 2; } else missing++;
      }
      for (let k = 0; k < have.length; k++) if (have[k] === 2) have[k] = 1;
      if (!missing) break;
    }
    for (let k = 0; k < have.length; k++) if (!have[k]) for (let c = 0; c < 3; c++) t[k * 3 + c] = flat[c];
    const f = new Float32Array(N * 3);
    for (let y = 0; y < H; y++) {
      const gy = clamp((y + 0.5) / tile - 0.5, 0, TY - 1);
      const ya = Math.floor(gy), yb = Math.min(TY - 1, ya + 1), fy = gy - ya;
      for (let x = 0; x < W; x++) {
        const gx = clamp((x + 0.5) / tile - 0.5, 0, TX - 1);
        const xa = Math.floor(gx), xb = Math.min(TX - 1, xa + 1), fx = gx - xa;
        for (let c = 0; c < 3; c++) {
          const a = t[(ya * TX + xa) * 3 + c], b = t[(ya * TX + xb) * 3 + c];
          const cc = t[(yb * TX + xa) * 3 + c], dd = t[(yb * TX + xb) * 3 + c];
          f[(y * W + x) * 3 + c] = (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + dd * fx) * fy;
        }
      }
    }
    return f;
  };

  // First pass: distance from the flat ring model; clean = clearly background.
  const d0 = new Float32Array(N);
  for (let i = 0; i < N; i++) d0[i] = dist(i, flat);
  const thr0 = Math.max(MIN_INK_CONTRAST / 2, (quantile(d0, 0.98) - quantile(d0, 0.5)) * 0.25 + quantile(d0, 0.5));
  let field = buildField((i) => d0[i] < thr0);
  const d = new Float32Array(N);
  for (let i = 0; i < N; i++) d[i] = dist(i, field, i * 3);

  // ── 3. Ink by hysteresis.
  const noiseLevel = quantile(d, 0.5);
  const contrast = quantile(d, 0.98);
  const ink = new Uint8Array(N);
  let inkOnly = contrast - noiseLevel >= MIN_INK_CONTRAST;
  if (inkOnly) {
    const hi = noiseLevel + 0.5 * (contrast - noiseLevel);
    const lo = noiseLevel + 0.2 * (contrast - noiseLevel);
    const stack: number[] = [];
    for (let i = 0; i < N; i++) if (d[i] >= hi) { ink[i] = 1; stack.push(i); }
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % W, y = (i / W) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ax = x + dx, ay = y + dy;
        if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
        const j = ay * W + ax;
        if (!ink[j] && d[j] >= lo) { ink[j] = 1; stack.push(j); }
      }
    }
    let count = 0;
    for (let i = 0; i < N; i++) count += ink[i];
    const frac = count / N;
    if (frac < 0.005 || frac > 0.7) inkOnly = false;
    else {
      // Re-estimate the field from the pixels that are truly clean.
      field = buildField((i) => !ink[i]);
    }
  }

  // ── 4. Write set: ink dilated by a halo (or the whole box).
  const halo = clamp(Math.round(lineHeightPx * 0.04), 1, 6);
  const write = new Uint8Array(N);
  if (inkOnly) {
    for (let i = 0; i < N; i++) {
      if (!ink[i]) continue;
      const x = i % W, y = (i / W) | 0;
      for (let dy = -halo; dy <= halo; dy++) for (let dx = -halo; dx <= halo; dx++) {
        const ax = x + dx, ay = y + dy;
        if (ax >= 0 && ay >= 0 && ax < W && ay < H) write[ay * W + ax] = 1;
      }
    }
  } else write.fill(1);

  // Grain: residual σ of the clean pixels against the field.
  let s2 = 0, sn = 0;
  for (let i = 0; i < N; i++) {
    if (write[i]) continue;
    for (let c = 0; c < 3; c++) { const r = px(i, c) - field[i * 3 + c]; s2 += r * r; sn++; }
  }
  const sigma = sn > 30 ? Math.sqrt(s2 / sn) : 0;
  const rnd = noise((x0 * 73856093) ^ (y0 * 19349663) ^ (W * 83492791));
  const patch = new Uint8ClampedArray(src);
  let written = 0;
  for (let i = 0; i < N; i++) {
    if (!write[i]) continue;
    const g = sigma > 1.5 ? rnd() * Math.min(sigma, 12) : 0;
    for (let c = 0; c < 3; c++) patch[i * 4 + c] = field[i * 3 + c] + g;
    patch[i * 4 + 3] = 255;
    written++;
  }

  // ── 5. Style read-back from the strong ink.
  let peak = 0;
  for (let i = 0; i < N; i++) if (d[i] > peak) peak = d[i];
  const strong = new Uint8Array(N);
  const fgc: number[][] = [[], [], []];
  let ix0 = W, iy0 = H, ix1 = -1, iy1 = -1;
  if (peak > 0) {
    for (let i = 0; i < N; i++) {
      if (d[i] < peak / 2 || (inkOnly && !ink[i])) continue;
      strong[i] = 1;
      for (let c = 0; c < 3; c++) fgc[c].push(px(i, c));
      const x = i % W, y = (i / W) | 0;
      if (x < ix0) ix0 = x; if (x > ix1) ix1 = x; if (y < iy0) iy0 = y; if (y > iy1) iy1 = y;
    }
  }
  const fg: [number, number, number] = fgc[0].length ? [median(fgc[0]), median(fgc[1]), median(fgc[2])] : [0, 0, 0];
  const bgAll: number[][] = [[], [], []];
  for (let i = 0; i < N; i += 3) for (let c = 0; c < 3; c++) bgAll[c].push(field[i * 3 + c]);
  const bg: [number, number, number] = [Math.round(median(bgAll[0])), Math.round(median(bgAll[1])), Math.round(median(bgAll[2]))];

  const inkH = iy1 >= iy0 ? iy1 - iy0 + 1 : 0;
  const size = Math.max(lineHeightPx, 1);
  const cap = Math.max(2, Math.round(size * 0.5));
  const runsIn = (ya: number, yb: number) => {
    const runs: number[] = [];
    for (let y = ya; y <= yb; y++) {
      let len = 0;
      for (let x = 0; x <= W; x++) {
        const on = x < W && strong[y * W + x] === 1;
        if (on) len++;
        else if (len) { if (len <= cap) runs.push(len); len = 0; }
      }
    }
    return runs;
  };
  const all = inkH ? runsIn(iy0, iy1) : [];
  const stem = median(all);
  const strokeRatio = all.length >= 12 ? stem / size : 0;
  const bold = strokeRatio >= BOLD_STROKE_RATIO && size >= MIN_BOLD_SIZE_PX;
  // Serif feet: the baseline band (bottom rows of the x-height body, found as
  // the lowest row band where most columns' ink ends) is much wider than stems.
  let serif = false;
  if (inkH >= 10 && all.length >= 12) {
    // Baseline ≈ the row where the most ink columns end (descenders are a minority).
    const ends = new Array(H).fill(0);
    for (let x = 0; x < W; x++) {
      for (let y = iy1; y >= iy0; y--) if (strong[y * W + x]) { ends[y]++; break; }
    }
    let base = iy1, best = -1;
    for (let y = iy0; y <= iy1; y++) if (ends[y] > best) { best = ends[y]; base = y; }
    const band = Math.max(1, Math.round(inkH * 0.06));
    const feet = runsIn(Math.max(iy0, base - band), base);
    const mid = runsIn(Math.max(iy0, base - Math.round(inkH * 0.4)), Math.max(iy0, base - Math.round(inkH * 0.25)));
    if (feet.length >= 6 && mid.length >= 6) serif = median(feet) >= 1.9 * Math.max(1, median(mid));
  }

  return {
    patch,
    box: { x: x0, y: y0, w: W, h: H },
    inkOnly,
    inkBox: ix1 >= ix0 ? { x0: x0 + ix0, y0: y0 + iy0, x1: x0 + ix1 + 1, y1: y0 + iy1 + 1 } : null,
    fg,
    bg,
    stemPx: all.length >= 12 ? stem : 0,
    strokeRatio,
    bold,
    serif,
    written,
    strong,
    inkMask: inkOnly ? ink : strong,
    writeMask: write,
  };
}
