// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan to PDF — the pure image maths (no DOM, unit-tested in Node):
 *
 *  - `findDocumentQuad`: the page's four corners in a photo. Downscale → gray →
 *    blur → two candidate masks (Otsu brightness: "paper is lighter than the
 *    table"; and Sobel edges closed + hole-filled: "the page outline is a closed
 *    loop") → largest component → convex hull → the maximum-area quadrilateral
 *    inscribed in the hull. Each candidate is scored by how rectangular it is
 *    (component area vs. hull vs. quad); the best wins, or null when nothing
 *    page-like is found (the UI then asks for manual corners).
 *  - `homography` / `warpPerspective`: the 3×3 projective map from the photo's
 *    quad to an upright rectangle, bilinear resampling.
 *  - `quadAspect`: the TRUE width/height of the photographed rectangle from its
 *    perspective image (Zhang & He, "Whiteboard scanning and image enhancement",
 *    2007), so a page shot at an angle comes out with A4/Letter proportions,
 *    not the squashed proportions of its outline.
 *  - `enhance`: Original / Document (shadow removal + white balance + levels) /
 *    Grayscale / Black & white (Bradley adaptive threshold on the de-shadowed
 *    luminance).
 */

export interface Pt { x: number; y: number }
/** Corners in order top-left, top-right, bottom-right, bottom-left (image y down). */
export type Quad = [Pt, Pt, Pt, Pt];
export type EnhanceMode = 'original' | 'document' | 'grayscale' | 'bw';
export type ScanRotation = 0 | 90 | 180 | 270;
type Pixels = Uint8ClampedArray | Uint8Array;

// ── grayscale + filters ──────────────────────────────────────────────────────

/** Rec.601 luma of an RGBA buffer. */
export function toGray(rgba: Pixels, w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return g;
}

/** Area-average downscale of a gray image so its long side ≤ maxSide. */
export function downscaleGray(g: Float32Array, w: number, h: number, maxSide: number): { gray: Float32Array; w: number; h: number; scale: number } {
  const f = Math.max(w, h) / maxSide;
  if (f <= 1) return { gray: g, w, h, scale: 1 };
  const nw = Math.max(1, Math.round(w / f));
  const nh = Math.max(1, Math.round(h / f));
  const out = new Float32Array(nw * nh);
  const sx = w / nw;
  const sy = h / nh;
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let s = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0, o = yy * w; xx < x1; xx++) s += g[o + xx];
      out[y * nw + x] = s / ((x1 - x0) * (y1 - y0));
    }
  }
  return { gray: out, w: nw, h: nh, scale: w / nw };
}

/** Separable box blur (clamped edges); two passes ≈ a Gaussian. */
export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src.slice();
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[o + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s / n;
      s += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / n;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Otsu's threshold over values in [0, max]. */
export function otsu(v: Float32Array, max = 255): number {
  const bins = 256;
  const hist = new Float64Array(bins);
  for (let i = 0; i < v.length; i++) hist[Math.min(bins - 1, Math.max(0, Math.floor((v[i] / max) * (bins - 1))))]++;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, bestT = 0;
  for (let t = 0; t < bins; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = v.length - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; bestT = t; }
  }
  return ((bestT + 0.5) / (bins - 1)) * max;
}

/** Sobel gradient magnitude. */
export function sobel(g: Float32Array, w: number, h: number): Float32Array {
  const m = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
      const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
      m[i] = Math.hypot(gx, gy);
    }
  }
  return m;
}

// ── binary masks ─────────────────────────────────────────────────────────────

/** Square-window morphology: erode (all set) or dilate (any set), radius r. */
export function morph(mask: Uint8Array, w: number, h: number, r: number, op: 'erode' | 'dilate'): Uint8Array {
  if (r < 1) return mask.slice();
  // Integral image → O(1) window counts.
  const I = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += mask[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const c = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      out[y * w + x] = op === 'erode' ? (c === (x1 - x0) * (y1 - y0) ? 1 : 0) : c > 0 ? 1 : 0;
    }
  }
  return out;
}

/** The largest 4-connected component of `mask` (1 = set). */
export function largestComponent(mask: Uint8Array, w: number, h: number): { mask: Uint8Array; area: number } {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let bestLabel = 0, bestArea = 0, next = 0;
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || label[s]) continue;
    next++;
    let sp = 0, area = 0;
    stack[sp++] = s;
    label[s] = next;
    while (sp) {
      const i = stack[--sp];
      area++;
      const x = i % w;
      if (x > 0 && mask[i - 1] && !label[i - 1]) { label[i - 1] = next; stack[sp++] = i - 1; }
      if (x < w - 1 && mask[i + 1] && !label[i + 1]) { label[i + 1] = next; stack[sp++] = i + 1; }
      if (i >= w && mask[i - w] && !label[i - w]) { label[i - w] = next; stack[sp++] = i - w; }
      if (i < w * (h - 1) && mask[i + w] && !label[i + w]) { label[i + w] = next; stack[sp++] = i + w; }
    }
    if (area > bestArea) { bestArea = area; bestLabel = next; }
  }
  const out = new Uint8Array(w * h);
  if (bestLabel) for (let i = 0; i < out.length; i++) out[i] = label[i] === bestLabel ? 1 : 0;
  return { mask: out, area: bestArea };
}

/** Fill every hole (unset region not connected to the border). */
export function fillHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const seed = (i: number) => { if (!mask[i] && !outside[i]) { outside[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (sp) {
    const i = stack[--sp];
    const x = i % w;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (i >= w) seed(i - w);
    if (i < w * (h - 1)) seed(i + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

// ── geometry ─────────────────────────────────────────────────────────────────

const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Convex hull (Andrew's monotone chain), counter-clockwise in math axes. */
export function convexHull(points: Pt[]): Pt[] {
  const p = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const lower: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Pt[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Absolute polygon area (shoelace). */
export function polygonArea(poly: Pt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

const tri = (a: Pt, b: Pt, c: Pt) => Math.abs(cross(a, b, c)) / 2;

/**
 * The maximum-area quadrilateral with vertices on a convex polygon. Exact
 * O(n³) search (for fixed i < k the best j and l are independent), on at most
 * 120 evenly-spaced hull vertices, then a local refinement on the full hull.
 */
export function maxAreaQuad(hull: Pt[]): Quad | null {
  const n0 = hull.length;
  if (n0 < 4) return null;
  const step = Math.max(1, n0 / 120);
  const idx: number[] = [];
  for (let t = 0; t < n0; t += step) idx.push(Math.floor(t));
  const pts = idx.map((i) => hull[i]);
  const n = pts.length;
  let best = -1;
  let bi = [0, 1, 2, 3];
  for (let i = 0; i < n - 3; i++) {
    for (let k = i + 2; k < n - 1; k++) {
      let bj = -1, aj = -1;
      for (let j = i + 1; j < k; j++) { const a = tri(pts[i], pts[j], pts[k]); if (a > aj) { aj = a; bj = j; } }
      let bl = -1, al = -1;
      for (let l = k + 1; l < n; l++) { const a = tri(pts[i], pts[k], pts[l]); if (a > al) { al = a; bl = l; } }
      if (aj + al > best) { best = aj + al; bi = [i, bj, k, bl]; }
    }
  }
  // Refine each vertex against its neighbours on the full hull.
  const cur = bi.map((t) => idx[t]);
  const area = (c: number[]) => polygonArea(c.map((t) => hull[t]));
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    for (let v = 0; v < 4; v++) {
      const span = Math.ceil(step) + 1;
      for (let d = -span; d <= span; d++) {
        if (!d) continue;
        const cand = cur.slice();
        cand[v] = (cur[v] + d + n0) % n0;
        if (new Set(cand).size < 4) continue;
        // Keep cyclic order.
        const sorted = cand.slice().sort((a, b) => a - b);
        const rot = sorted.indexOf(cand[0]);
        const ordered = sorted.slice(rot).concat(sorted.slice(0, rot));
        if (ordered.some((x, q) => x !== cand[q])) continue;
        if (area(cand) > area(cur) + 1e-9) { cur[v] = cand[v]; improved = true; }
      }
    }
  }
  return orderQuad(cur.map((t) => hull[t]));
}

/** Order 4 points as TL, TR, BR, BL (image coordinates, y down). */
export function orderQuad(pts: Pt[]): Quad {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  // Clockwise on screen = increasing atan2 with y down.
  const byAngle = pts.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let tl = 0;
  for (let i = 1; i < 4; i++) if (byAngle[i].x + byAngle[i].y < byAngle[tl].x + byAngle[tl].y) tl = i;
  return [0, 1, 2, 3].map((k) => ({ ...byAngle[(tl + k) % 4] })) as Quad;
}

export function isConvexQuad(q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross(q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
    if (Math.abs(c) < 1e-9) return false;
    const s = Math.sign(c);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

export interface QuadResult { quad: Quad; confidence: number; method: 'brightness' | 'edges' }

function quadFromMask(mask: Uint8Array, w: number, h: number): { quad: Quad; confidence: number } | null {
  const { mask: comp, area } = largestComponent(mask, w, h);
  if (area < w * h * 0.08) return null;
  const filled = fillHoles(comp, w, h);
  let filledArea = 0;
  const pts: Pt[] = [];
  for (let y = 0; y < h; y++) {
    let x0 = -1, x1 = -1;
    for (let x = 0; x < w; x++) if (filled[y * w + x]) { filledArea++; if (x0 < 0) x0 = x; x1 = x; }
    if (x0 >= 0) { pts.push({ x: x0, y: y + 0.5 }, { x: x1 + 1, y: y + 0.5 }); }
  }
  const hull = convexHull(pts);
  const hullArea = polygonArea(hull);
  const quad = maxAreaQuad(hull);
  if (!quad || !hullArea) return null;
  const qa = polygonArea(quad);
  const frac = qa / (w * h);
  if (frac < 0.1 || frac > 0.97) return null; // too small, or the whole frame (no page edge visible)
  if (!isConvexQuad(quad)) return null;
  const solidity = filledArea / hullArea;
  const quadFit = qa / hullArea;
  const confidence = Math.max(0, Math.min(1, Math.min(solidity, quadFit)));
  return { quad, confidence };
}

/**
 * Find the document's corners in an RGBA photo. Returns corners in the input's
 * pixel coordinates, or null when no page-like quadrilateral was found.
 */
export function findDocumentQuad(rgba: Pixels, w: number, h: number, opts: { maxSide?: number; refineSide?: number; minConfidence?: number } = {}): QuadResult | null {
  const full = toGray(rgba, w, h);
  const { gray: g, w: sw, h: sh, scale } = downscaleGray(full, w, h, opts.maxSide ?? 400);
  const blurred = boxBlur(boxBlur(g, sw, sh, 1), sw, sh, 1);
  const r = Math.max(1, Math.round(Math.max(sw, sh) / 160));
  const cands: QuadResult[] = [];

  // A — paper is brighter than the surface it lies on.
  const t = otsu(blurred);
  const bright = new Uint8Array(sw * sh);
  for (let i = 0; i < bright.length; i++) bright[i] = blurred[i] > t ? 1 : 0;
  // Opening (erode → dilate) cuts thin bridges to bright clutter.
  const a = quadFromMask(morph(morph(bright, sw, sh, r, 'erode'), sw, sh, r, 'dilate'), sw, sh);
  if (a) cands.push({ ...a, method: 'brightness' });

  // B — the page outline is a strong closed edge loop.
  const mag = sobel(blurred, sw, sh);
  const et = otsu(mag, Math.max(1, mag.reduce((m, v) => (v > m ? v : m), 0)));
  const edges = new Uint8Array(sw * sh);
  for (let i = 0; i < edges.length; i++) edges[i] = mag[i] > et ? 1 : 0;
  const closed = morph(edges, sw, sh, r, 'dilate');
  const filled = fillHoles(closed, sw, sh);
  const b = quadFromMask(morph(filled, sw, sh, r + 1, 'erode'), sw, sh);
  if (b) {
    // The erosion shrank the region by ~(r+1)px on each side; grow it back.
    const c = b.quad.reduce((s, p) => ({ x: s.x + p.x / 4, y: s.y + p.y / 4 }), { x: 0, y: 0 });
    const grown = b.quad.map((p) => {
      const dx = p.x - c.x, dy = p.y - c.y, d = Math.hypot(dx, dy) || 1;
      return { x: p.x + (dx / d) * (r + 1) * Math.SQRT2 * 0.5, y: p.y + (dy / d) * (r + 1) * Math.SQRT2 * 0.5 };
    }) as Quad;
    cands.push({ quad: grown, confidence: b.confidence * 0.97, method: 'edges' });
  }

  cands.sort((p, q) => q.confidence - p.confidence);
  const best = cands[0];
  if (!best || best.confidence < (opts.minConfidence ?? 0.82)) return null;
  const clamp = (v: number, m: number) => Math.max(0, Math.min(m, v));
  // Sub-pixel corners: fit each side to the strongest edge near it at a finer scale.
  const fine = downscaleGray(full, w, h, opts.refineSide ?? 1000);
  const fineBlur = boxBlur(fine.gray, fine.w, fine.h, 1);
  const k = scale / fine.scale;
  const coarse = best.quad.map((p) => ({ x: p.x * k, y: p.y * k })) as Quad;
  const refined = refineQuad(fineBlur, fine.w, fine.h, coarse, Math.max(3, 2.5 * k * r)) ?? coarse;
  return {
    ...best,
    quad: refined.map((p) => ({ x: clamp(p.x * fine.scale, w), y: clamp(p.y * fine.scale, h) })) as Quad,
  };
}

function sampleGray(g: Float32Array, w: number, h: number, x: number, y: number): number {
  const x0 = Math.max(0, Math.min(w - 2, Math.floor(x))), y0 = Math.max(0, Math.min(h - 2, Math.floor(y)));
  const ax = Math.max(0, Math.min(1, x - x0)), ay = Math.max(0, Math.min(1, y - y0));
  const i = y0 * w + x0;
  const t = g[i] + (g[i + 1] - g[i]) * ax;
  const b = g[i + w] + (g[i + w + 1] - g[i + w]) * ax;
  return t + (b - t) * ay;
}

/** Total-least-squares line through points: returns (point, unit direction). */
function fitLine(pts: Pt[]): { p: Pt; d: Pt } {
  const n = pts.length;
  const mx = pts.reduce((s, q) => s + q.x, 0) / n, my = pts.reduce((s, q) => s + q.y, 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const q of pts) { const dx = q.x - mx, dy = q.y - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: { x: mx, y: my }, d: { x: Math.cos(theta), y: Math.sin(theta) } };
}

/**
 * Snap each side of `q` to the strongest brightness step within ±`reach` px of
 * it (sampled along the normal, robust line fit), then intersect neighbouring
 * sides. Null when the refinement doesn't hold up (weak edges, big jumps).
 */
export function refineQuad(g: Float32Array, w: number, h: number, q: Quad, reach: number): Quad | null {
  const lines: { p: Pt; d: Pt }[] = [];
  for (let e = 0; e < 4; e++) {
    const a = q[e], b = q[(e + 1) % 4];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 8) return null;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    const nx = -uy, ny = ux;
    const hits: { p: Pt; s: number }[] = [];
    const N = 48;
    for (let i = 0; i < N; i++) {
      const t = 0.12 + (0.76 * i) / (N - 1);
      const cx = a.x + (b.x - a.x) * t, cy = a.y + (b.y - a.y) * t;
      let bestS = 0, bestO = 0;
      for (let o = -reach; o <= reach; o += 0.5) {
        const x1 = cx + nx * (o - 0.75), y1 = cy + ny * (o - 0.75);
        const x2 = cx + nx * (o + 0.75), y2 = cy + ny * (o + 0.75);
        if (x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0 || x1 >= w - 1 || x2 >= w - 1 || y1 >= h - 1 || y2 >= h - 1) continue;
        const s = Math.abs(sampleGray(g, w, h, x2, y2) - sampleGray(g, w, h, x1, y1));
        if (s > bestS) { bestS = s; bestO = o; }
      }
      if (bestS > 12) hits.push({ p: { x: cx + nx * bestO, y: cy + ny * bestO }, s: bestS });
    }
    if (hits.length < N / 3) return null;
    let line = fitLine(hits.map((h2) => h2.p));
    // One round of outlier rejection.
    const res = hits.map((h2) => Math.abs((h2.p.x - line.p.x) * -line.d.y + (h2.p.y - line.p.y) * line.d.x));
    const med = res.slice().sort((x, y) => x - y)[res.length >> 1];
    const keep = hits.filter((_, i) => res[i] <= Math.max(1, 2.5 * med));
    if (keep.length < N / 3) return null;
    line = fitLine(keep.map((h2) => h2.p));
    lines.push(line);
  }
  const out: Pt[] = [];
  for (let c = 0; c < 4; c++) {
    const l1 = lines[(c + 3) % 4], l2 = lines[c];
    const den = l1.d.x * l2.d.y - l1.d.y * l2.d.x;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((l2.p.x - l1.p.x) * l2.d.y - (l2.p.y - l1.p.y) * l2.d.x) / den;
    const p = { x: l1.p.x + l1.d.x * t, y: l1.p.y + l1.d.y * t };
    if (Math.hypot(p.x - q[c].x, p.y - q[c].y) > reach * 2) return null;
    out.push(p);
  }
  const rq = out as Quad;
  return isConvexQuad(rq) ? rq : null;
}

// ── homography ───────────────────────────────────────────────────────────────

/** Solve A x = b (n×n) by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** 3×3 homography (row-major, h33 = 1) mapping src[i] → dst[i]. */
export function homography(src: Pt[], dst: Pt[]): number[] {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  if (!h) throw new Error('Those corners don’t form a usable page outline.');
  return [...h, 1];
}

export function applyHomography(H: number[], p: Pt): Pt {
  const d = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / d, y: (H[3] * p.x + H[4] * p.y + H[5]) / d };
}

/**
 * Width / height of the real rectangle whose perspective image is `q`, with the
 * principal point at the image centre (u0, v0). Zhang & He 2007, with a focal
 * length prior when it can't be observed; falls back to the outline's own
 * proportions when the estimate is implausible (noisy corners).
 */
export function quadAspect(q: Quad, imgW: number, imgH: number): number {
  const [tl, tr, br, bl] = q;
  const edgeRatio = Math.max(Math.hypot(tr.x - tl.x, tr.y - tl.y), Math.hypot(br.x - bl.x, br.y - bl.y)) /
    Math.max(1e-6, Math.max(Math.hypot(bl.x - tl.x, bl.y - tl.y), Math.hypot(br.x - tr.x, br.y - tr.y)));
  const u0 = imgW / 2, v0 = imgH / 2;
  const v3 = (p: Pt): [number, number, number] => [p.x, p.y, 1];
  const cr = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dt = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const m1 = v3(tl), m2 = v3(tr), m3 = v3(bl), m4 = v3(br);
  const k2 = dt(cr(m1, m4), m3) / dt(cr(m2, m4), m3);
  const k3 = dt(cr(m1, m4), m2) / dt(cr(m3, m4), m2);
  const n2 = m2.map((v, i) => k2 * v - m1[i]);
  const n3 = m3.map((v, i) => k3 * v - m1[i]);
  // Focal length from the two vanishing points; when one is at infinity (a pure
  // tilt about an image axis) it is unobservable, so use a typical phone/webcam
  // prior (~66° horizontal field of view → f ≈ 0.8 × the long side).
  const prior = 0.8 * Math.max(imgW, imgH);
  let f2 = prior * prior;
  const nz = n2[2] * n3[2];
  if (Math.abs(nz) > 1e-9 * (Math.hypot(n2[0], n2[1]) * Math.hypot(n3[0], n3[1]))) {
    const est = -((n2[0] * n3[0] - (n2[0] * n3[2] + n2[2] * n3[0]) * u0 + n2[2] * n3[2] * u0 * u0) +
      (n2[1] * n3[1] - (n2[1] * n3[2] + n2[2] * n3[1]) * v0 + n2[2] * n3[2] * v0 * v0)) / nz;
    // Only trust a plausible estimate (≈ 25°–120° field of view).
    if (Number.isFinite(est) && est > (0.3 * prior) ** 2 && est < (3 * prior) ** 2) f2 = est;
  }
  const len = (n: number[]) => ((n[0] - u0 * n[2]) ** 2 + (n[1] - v0 * n[2]) ** 2) / f2 + n[2] ** 2;
  const ratio = Math.sqrt(len(n2) / len(n3));
  if (!Number.isFinite(ratio) || ratio <= 0) return edgeRatio;
  // Guard against wild estimates from noisy corners.
  if (ratio / edgeRatio > 1.8 || edgeRatio / ratio > 1.8) return edgeRatio;
  return ratio;
}

/** Output pixel size for a quad: the longer edges, corrected to the true aspect, capped at `maxSide`. */
export function outputSize(q: Quad, imgW: number, imgH: number, maxSide = 2400): { width: number; height: number } {
  const [tl, tr, br, bl] = q;
  const w = Math.max(Math.hypot(tr.x - tl.x, tr.y - tl.y), Math.hypot(br.x - bl.x, br.y - bl.y));
  const h = Math.max(Math.hypot(bl.x - tl.x, bl.y - tl.y), Math.hypot(br.x - tr.x, br.y - tr.y));
  const aspect = quadAspect(q, imgW, imgH);
  // Keep the larger measured side; derive the other from the true aspect.
  let W: number, H: number;
  if (w / aspect >= h) { W = w; H = w / aspect; } else { H = h; W = h * aspect; }
  const f = Math.min(1, maxSide / Math.max(W, H));
  return { width: Math.max(1, Math.round(W * f)), height: Math.max(1, Math.round(H * f)) };
}

/** Re-label a quad's corners so the warp output is rotated clockwise by `rot`. */
export function rotateQuad(q: Quad, rot: ScanRotation): Quad {
  const k = (rot / 90) % 4;
  return [0, 1, 2, 3].map((i) => q[(i - k + 4) % 4]) as Quad;
}

/**
 * Perspective-correct `q` in the source to an upright `dw × dh` RGBA image
 * (bilinear; pixels outside the source come out white).
 */
export function warpPerspective(src: Pixels, sw: number, sh: number, q: Quad, dw: number, dh: number): Uint8ClampedArray {
  const H = homography([{ x: 0, y: 0 }, { x: dw, y: 0 }, { x: dw, y: dh }, { x: 0, y: dh }], q);
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const yy = y + 0.5;
    for (let x = 0; x < dw; x++) {
      const xx = x + 0.5;
      const d = H[6] * xx + H[7] * yy + H[8];
      const fx = (H[0] * xx + H[1] * yy + H[2]) / d - 0.5;
      const fy = (H[3] * xx + H[4] * yy + H[5]) / d - 0.5;
      const o = (y * dw + x) * 4;
      if (fx < -0.5 || fy < -0.5 || fx > sw - 0.5 || fy > sh - 0.5) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 255; continue; }
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)));
      const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
      const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
      const ax = Math.max(0, Math.min(1, fx - x0)), ay = Math.max(0, Math.min(1, fy - y0));
      const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      for (let c = 0; c < 3; c++) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * ax;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * ax;
        out[o + c] = top + (bot - top) * ay;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

// ── enhancement ──────────────────────────────────────────────────────────────

/**
 * Per-channel paper-colour estimate (the "background"): block maxima on a coarse
 * grid, dilated (so text blocks take their neighbours' paper), smoothed, then
 * bilinearly upsampled. Dividing by it removes shadows, gradients and colour casts.
 */
function background(rgba: Pixels, w: number, h: number): Float32Array[] {
  const B = Math.max(8, Math.round(Math.min(w, h) / 32));
  const gw = Math.ceil(w / B), gh = Math.ceil(h / B);
  const out: Float32Array[] = [];
  for (let c = 0; c < 3; c++) {
    const grid = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        // The block's second-brightest value: paper, robust to a single glare pixel.
        let m1 = 0, m2 = 0;
        for (let y = gy * B; y < Math.min(h, gy * B + B); y++) {
          for (let x = gx * B; x < Math.min(w, gx * B + B); x++) {
            const v = rgba[(y * w + x) * 4 + c];
            if (v > m1) { m2 = m1; m1 = v; } else if (v > m2) m2 = v;
          }
        }
        grid[gy * gw + gx] = m2 || m1;
      }
    }
    // Dilate 1 cell, then blur 1 cell.
    const dil = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = Math.min(gh - 1, Math.max(0, y + dy)), xx = Math.min(gw - 1, Math.max(0, x + dx));
        m = Math.max(m, grid[yy * gw + xx]);
      }
      dil[y * gw + x] = m;
    }
    const smooth = boxBlur(dil, gw, gh, 1);
    const full = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.max(0, Math.min(gh - 1, (y + 0.5) / B - 0.5));
      const y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ay = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.max(0, Math.min(gw - 1, (x + 0.5) / B - 0.5));
        const x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), ax = fx - x0;
        const t = smooth[y0 * gw + x0] + (smooth[y0 * gw + x1] - smooth[y0 * gw + x0]) * ax;
        const b = smooth[y1 * gw + x0] + (smooth[y1 * gw + x1] - smooth[y1 * gw + x0]) * ax;
        full[y * w + x] = Math.max(24, t + (b - t) * ay);
      }
    }
    out.push(full);
  }
  return out;
}

function percentile(hist: Float64Array, total: number, p: number): number {
  let acc = 0;
  for (let i = 0; i < hist.length; i++) { acc += hist[i]; if (acc >= total * p) return i; }
  return hist.length - 1;
}

/** Remove shadows + white-balance (paper → white), then stretch levels. In place. */
function documentLook(rgba: Pixels, w: number, h: number): void {
  const bg = background(rgba, w, h);
  const hist = new Float64Array(256);
  for (let i = 0, j = 0; j < w * h; i += 4, j++) {
    for (let c = 0; c < 3; c++) rgba[i + c] = Math.min(255, (rgba[i + c] / bg[c][j]) * 255);
    hist[Math.round(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2])]++;
  }
  const lo = Math.min(90, percentile(hist, w * h, 0.01));
  const hi = 238;
  const k = 255 / Math.max(1, hi - lo);
  for (let i = 0; i < rgba.length; i += 4) for (let c = 0; c < 3; c++) rgba[i + c] = Math.max(0, Math.min(255, (rgba[i + c] - lo) * k));
}

/**
 * Apply an enhancement in place to an RGBA image.
 *  - document: shadow removal + white balance + contrast (colour kept)
 *  - grayscale: luminance, levels-stretched
 *  - bw: Bradley adaptive threshold on the de-shadowed luminance
 */
export function enhance(rgba: Pixels, w: number, h: number, mode: EnhanceMode): void {
  if (mode === 'original') return;
  if (mode === 'grayscale') {
    const g = toGray(rgba, w, h);
    const hist = new Float64Array(256);
    for (let j = 0; j < g.length; j++) hist[Math.round(g[j])]++;
    const lo = percentile(hist, g.length, 0.005), hi = Math.max(lo + 1, percentile(hist, g.length, 0.995));
    const k = 255 / (hi - lo);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) rgba[i] = rgba[i + 1] = rgba[i + 2] = Math.max(0, Math.min(255, (g[j] - lo) * k));
    return;
  }
  documentLook(rgba, w, h);
  if (mode === 'document') return;
  // Black & white: Bradley–Roth adaptive threshold (integral image).
  const g = toGray(rgba, w, h);
  const s = Math.max(15, Math.round(Math.max(w, h) / 32)) | 1;
  const r = s >> 1;
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += g[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const T = 0.15;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const sum = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      const v = g[y * w + x] < mean * (1 - T) && g[y * w + x] < 200 ? 0 : 255;
      const o = (y * w + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
    }
  }
}

/** Default corners when nothing is detected: the full photo, inset 4 %. */
export function defaultQuad(w: number, h: number, inset = 0.04): Quad {
  const ix = w * inset, iy = h * inset;
  return [{ x: ix, y: iy }, { x: w - ix, y: iy }, { x: w - ix, y: h - iy }, { x: ix, y: h - iy }];
}
