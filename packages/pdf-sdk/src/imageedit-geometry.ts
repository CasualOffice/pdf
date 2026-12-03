// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure geometry for editing PDF image objects (Edit images). No PDFium, no DOM —
 * unit-tested in tools/render-parity/verify-edit-images.test.ts.
 *
 * Conventions (ISO 32000 §8.3.3): a matrix is [a b c d e f] and maps a point as
 *   x' = a·x + c·y + e,   y' = b·x + d·y + f.
 * An image is painted into the unit square of its object matrix, so the image's
 * page placement is that square's transform. (u, v) are unit-square coordinates:
 * u → right, v → UP, and the image's first pixel row lies at v = 1 (its top).
 * Page boxes are PDF user space: bottom-left origin, points.
 */

export type Mat = [number, number, number, number, number, number];

export interface PageBox {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/** A sub-rectangle of the image's unit square (0..1 each, u0<u1, v0<v1). */
export interface UV {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

/** Apply m1, then m2. */
export function concat(m1: Mat, m2: Mat): Mat {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2,
  ];
}

export function applyPoint(m: Mat, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function det(m: Mat): number {
  return m[0] * m[3] - m[1] * m[2];
}

export function invert(m: Mat): Mat {
  const D = det(m);
  if (Math.abs(D) < 1e-12) throw new Error('This image has no size, so it can’t be edited.');
  const [a, b, c, d, e, f] = m;
  return [d / D, -b / D, -c / D, a / D, (c * f - d * e) / D, (b * e - a * f) / D];
}

/** Axis-aligned bounding box of the image (the unit square through `m`). */
export function bboxOf(m: Mat): PageBox {
  const pts = [applyPoint(m, 0, 0), applyPoint(m, 1, 0), applyPoint(m, 0, 1), applyPoint(m, 1, 1)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) };
}

export const boxW = (b: PageBox) => b.right - b.left;
export const boxH = (b: PageBox) => b.top - b.bottom;

/** The affine map taking axis-aligned box `from` onto box `to`. */
export function boxToBox(from: PageBox, to: PageBox): Mat {
  const sx = boxW(to) / (boxW(from) || 1);
  const sy = boxH(to) / (boxH(from) || 1);
  return [sx, 0, 0, sy, to.left - from.left * sx, to.bottom - from.bottom * sy];
}

/** Move/resize: the matrix whose bounding box is `to` (orientation kept). */
export function placeInBox(m: Mat, to: PageBox): Mat {
  return concat(m, boxToBox(bboxOf(m), to));
}

export function translate(m: Mat, dx: number, dy: number): Mat {
  return concat(m, [1, 0, 0, 1, dx, dy]);
}

/** Apply `t` about the centre of the image's bounding box. */
function aboutCentre(m: Mat, t: Mat): Mat {
  const b = bboxOf(m);
  const cx = (b.left + b.right) / 2;
  const cy = (b.bottom + b.top) / 2;
  return concat(concat(concat(m, [1, 0, 0, 1, -cx, -cy]), t), [1, 0, 0, 1, cx, cy]);
}

/** Rotate 90° about the image centre (clockwise as seen on the page). */
export function rotate90(m: Mat, clockwise = true): Mat {
  // Page space is y-up: clockwise on screen is (x, y) → (y, −x).
  return aboutCentre(m, clockwise ? [0, -1, 1, 0, 0, 0] : [0, 1, -1, 0, 0, 0]);
}

/** Mirror about the image centre: 'h' = left↔right, 'v' = top↔bottom. */
export function flip(m: Mat, axis: 'h' | 'v'): Mat {
  return aboutCentre(m, axis === 'h' ? [-1, 0, 0, 1, 0, 0] : [1, 0, 0, -1, 0, 0]);
}

export type Handle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

/**
 * Resize `box` by dragging `handle` by (dx, dy) page points (y-up). Corner
 * handles keep the aspect ratio unless `free` (Shift); edge handles change one
 * dimension. The opposite edge/corner stays put; never smaller than `min`.
 */
export function resizeBox(box: PageBox, handle: Handle, dx: number, dy: number, free = false, min = 4): PageBox {
  let { left, bottom, right, top } = box;
  const w0 = boxW(box);
  const h0 = boxH(box);
  if (handle.includes('w')) left = Math.min(left + dx, right - min);
  if (handle.includes('e')) right = Math.max(right + dx, left + min);
  if (handle.includes('s')) bottom = Math.min(bottom + dy, top - min);
  if (handle.includes('n')) top = Math.max(top + dy, bottom + min);
  const corner = handle.length === 2;
  if (corner && !free && w0 > 0 && h0 > 0) {
    // Keep the aspect: the larger relative change wins, the other follows.
    const sx = (right - left) / w0;
    const sy = (top - bottom) / h0;
    const s = Math.max(Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy, min / Math.min(w0, h0));
    const w = w0 * s;
    const h = h0 * s;
    if (handle.includes('w')) left = right - w;
    else right = left + w;
    if (handle.includes('s')) bottom = top - h;
    else top = bottom + h;
  }
  return { left, bottom, right, top };
}

/**
 * The crop rectangle (page space, axis-aligned, inside the image bbox) expressed
 * in the image's unit square — works for any rotation/flip of the image.
 */
export function cropToUV(m: Mat, crop: PageBox): UV {
  const inv = invert(m);
  const pts = [
    applyPoint(inv, crop.left, crop.bottom),
    applyPoint(inv, crop.right, crop.bottom),
    applyPoint(inv, crop.left, crop.top),
    applyPoint(inv, crop.right, crop.top),
  ];
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const us = pts.map((p) => clamp(p[0]));
  const vs = pts.map((p) => clamp(p[1]));
  return { u0: Math.min(...us), v0: Math.min(...vs), u1: Math.max(...us), v1: Math.max(...vs) };
}

/** The object matrix for an image cropped to `uv` (its visible part stays put). */
export function croppedMatrix(m: Mat, uv: UV): Mat {
  return concat([uv.u1 - uv.u0, 0, 0, uv.v1 - uv.v0, uv.u0, uv.v0], m);
}

/** Pixel rectangle (top-left origin) of `uv` in a W×H image. */
export function uvToPixels(uv: UV, W: number, H: number): { x: number; y: number; w: number; h: number } {
  const x0 = Math.max(0, Math.min(W - 1, Math.floor(uv.u0 * W + 1e-6)));
  const x1 = Math.max(x0 + 1, Math.min(W, Math.ceil(uv.u1 * W - 1e-6)));
  const y0 = Math.max(0, Math.min(H - 1, Math.floor((1 - uv.v1) * H + 1e-6)));
  const y1 = Math.max(y0 + 1, Math.min(H, Math.ceil((1 - uv.v0) * H - 1e-6)));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** True when the crop actually removes something (> half a percent on a side). */
export function isRealCrop(uv: UV): boolean {
  return uv.u0 > 0.005 || uv.v0 > 0.005 || uv.u1 < 0.995 || uv.v1 < 0.995;
}

/** An upright matrix placing an image of `aspect` (w/h) centred inside `frame`. */
export function fitContain(frame: PageBox, aspect: number): Mat {
  const fw = boxW(frame);
  const fh = boxH(frame);
  let w = fw;
  let h = fw / aspect;
  if (h > fh) {
    h = fh;
    w = fh * aspect;
  }
  return [w, 0, 0, h, frame.left + (fw - w) / 2, frame.bottom + (fh - h) / 2];
}

/**
 * Keep a moved box at least partly on the page: at least `keep` points of it (or
 * all of it, if smaller) stay inside `page`, so an image can never be dragged
 * out of reach.
 */
export function clampMove(box: PageBox, dx: number, dy: number, page: PageBox, keep = 24): [number, number] {
  const kx = Math.min(keep, boxW(box));
  const ky = Math.min(keep, boxH(box));
  const minDx = page.left + kx - box.right;
  const maxDx = page.right - kx - box.left;
  const minDy = page.bottom + ky - box.top;
  const maxDy = page.top - ky - box.bottom;
  return [Math.min(maxDx, Math.max(minDx, dx)), Math.min(maxDy, Math.max(minDy, dy))];
}

/** Scale (w, h) down so w·h ≤ maxPixels and max(w, h) ≤ maxSide. */
export function boundPixels(w: number, h: number, maxPixels: number, maxSide: number): { width: number; height: number; scale: number } {
  let s = Math.min(1, maxSide / Math.max(w, h, 1), Math.sqrt(maxPixels / Math.max(1, w * h)));
  if (!Number.isFinite(s) || s <= 0) s = 1;
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)), scale: s };
}
