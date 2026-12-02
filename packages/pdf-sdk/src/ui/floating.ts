// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * ONE placement mechanism for everything that floats next to something else:
 * the annotation object bar, the tool-strip split-button menus. (UX audit
 * family A: bars that stacked off-screen, under the status bar, or opened
 * upward over the header all came from per-widget CSS guesses.)
 *
 * Rules, in order:
 *  1. Open on the preferred side of the anchor (below by default) when the
 *     floating element fits there inside the boundary.
 *  2. Otherwise flip to the other side if it fits there.
 *  3. Otherwise use whichever side has more room, clamped into the boundary.
 *  4. Horizontally: start-aligned or centred on the anchor, clamped into the
 *     boundary (with a small margin).
 *
 * `computeFloatingPosition` is pure (unit-tested); `useFloating` applies it with
 * `position: fixed`, re-placing every frame while open (anchors move on scroll,
 * zoom and drag) and correcting for any ancestor that is a containing block
 * for fixed elements (transform / filter / contain).
 */
import { useLayoutEffect, useRef } from 'react';

export interface Box { left: number; top: number; width: number; height: number }
export interface FloatOptions {
  prefer?: 'below' | 'above';
  align?: 'start' | 'center';
  /** Space between the anchor and the floating element (px). */
  gap?: number;
  /** Minimum distance kept from the boundary edges (px). */
  margin?: number;
}
export interface FloatPosition { left: number; top: number; side: 'below' | 'above' }

export function computeFloatingPosition(anchor: Box, size: { width: number; height: number }, boundary: Box, opts: FloatOptions = {}): FloatPosition {
  const gap = opts.gap ?? 8;
  const margin = opts.margin ?? 8;
  const prefer = opts.prefer ?? 'below';
  const bTop = boundary.top + margin;
  const bBottom = boundary.top + boundary.height - margin;
  const belowTop = anchor.top + anchor.height + gap;
  const aboveTop = anchor.top - gap - size.height;
  const fitsBelow = belowTop + size.height <= bBottom;
  const fitsAbove = aboveTop >= bTop;
  let side: 'below' | 'above';
  if (prefer === 'below') side = fitsBelow || !fitsAbove ? 'below' : 'above';
  else side = fitsAbove || !fitsBelow ? 'above' : 'below';
  if (!fitsBelow && !fitsAbove) {
    // Neither fits: take the roomier side, then clamp.
    side = bBottom - (anchor.top + anchor.height) >= anchor.top - bTop ? 'below' : 'above';
  }
  let top = side === 'below' ? belowTop : aboveTop;
  top = Math.min(Math.max(top, bTop), Math.max(bTop, bBottom - size.height));
  let left = opts.align === 'center' ? anchor.left + anchor.width / 2 - size.width / 2 : anchor.left;
  const bLeft = boundary.left + margin;
  const bRight = boundary.left + boundary.width - margin;
  left = Math.min(Math.max(left, bLeft), Math.max(bLeft, bRight - size.width));
  return { left: Math.round(left), top: Math.round(top), side };
}

const boxOf = (r: DOMRect | Box): Box => ({ left: r.left, top: r.top, width: r.width, height: r.height });
export const windowBox = (): Box => ({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight });

/** Place `el` (position: fixed) next to `anchor` inside `boundary`. Returns false when the anchor is out of view. */
export function placeFloating(el: HTMLElement, anchor: DOMRect | Box, boundary: Box, opts: FloatOptions = {}): boolean {
  const a = boxOf(anchor);
  const visible = a.top + a.height > boundary.top && a.top < boundary.top + boundary.height && a.left + a.width > boundary.left && a.left < boundary.left + boundary.width;
  el.style.visibility = visible ? '' : 'hidden';
  if (!visible) return false;
  const size = { width: el.offsetWidth, height: el.offsetHeight };
  const p = computeFloatingPosition(a, size, boundary, opts);
  el.style.position = 'fixed';
  el.style.left = `${p.left}px`;
  el.style.top = `${p.top}px`;
  el.dataset.side = p.side;
  // A transformed / contained ancestor turns `fixed` into "relative to it":
  // measure where the element actually landed and shift by the difference.
  const r = el.getBoundingClientRect();
  const dx = p.left - r.left;
  const dy = p.top - r.top;
  if (Math.abs(dx) > 0.5) el.style.left = `${p.left + dx}px`;
  if (Math.abs(dy) > 0.5) el.style.top = `${p.top + dy}px`;
  return true;
}

/**
 * Keep `floatRef` placed next to `getAnchor()` inside `getBoundary()` while
 * `open`. Re-places on every animation frame only when the anchor, boundary or
 * own size actually changed (cheap: a few rect reads per frame).
 */
export function useFloating(
  open: boolean,
  floatRef: React.RefObject<HTMLElement>,
  getAnchor: () => Element | null,
  getBoundary: () => Box = windowBox,
  opts: FloatOptions = {},
) {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const getAnchorRef = useRef(getAnchor);
  getAnchorRef.current = getAnchor;
  const getBoundaryRef = useRef(getBoundary);
  getBoundaryRef.current = getBoundary;
  useLayoutEffect(() => {
    if (!open) return;
    let raf = 0;
    let last = '';
    const tick = () => {
      const el = floatRef.current;
      const anchor = getAnchorRef.current();
      if (el && anchor) {
        const a = anchor.getBoundingClientRect();
        const b = getBoundaryRef.current();
        const key = [a.left, a.top, a.width, a.height, b.left, b.top, b.width, b.height, el.offsetWidth, el.offsetHeight].map((n) => Math.round(n)).join(',');
        if (key !== last) {
          last = key;
          placeFloating(el, a, b, optsRef.current);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [open, floatRef]);
}
