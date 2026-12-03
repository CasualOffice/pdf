// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Themed tooltips for every `title=` in the app — replaces the browser's native
 * tooltip (OS-styled, slow, unthemed, never shown on keyboard focus).
 *
 * One delegated listener; components keep using plain `title` (and their
 * aria-label), so nothing changes for the accessibility tree or for tests. While
 * a tooltip is up, the element's `title` is parked in `data-cpdf-tip` (so the
 * native one can't also appear) and restored when it hides.
 *
 * WCAG 1.4.13 (content on hover or focus): dismissible (Escape), hoverable (the
 * pointer can move onto the bubble), persistent (stays until the pointer/focus
 * leaves). Also shown on keyboard focus (:focus-visible), which native titles
 * never are. Touch: not shown (no hover; the native title isn't either).
 */

import { keyLabel } from '@casualoffice/pdf';

const SHOW_DELAY = 450; // ms before the first tooltip
const WARM_MS = 400; // moving between controls within this window shows instantly
const GAP = 6; // px between control and bubble

let tip: HTMLDivElement | null = null;
let owner: HTMLElement | null = null;
let timer = 0;
let lastHidden = 0;

function bubble(): HTMLDivElement {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'cpdf-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.id = 'cpdf-tooltip';
  tip.hidden = true;
  tip.addEventListener('pointerleave', (e) => {
    if (owner && e.relatedTarget instanceof Node && owner.contains(e.relatedTarget)) return;
    hide();
  });
  document.body.appendChild(tip);
  return tip;
}

function textOf(el: HTMLElement): string {
  return el.getAttribute('title') || el.dataset.cpdfTip || '';
}

function park(el: HTMLElement) {
  const t = el.getAttribute('title');
  if (t) {
    el.dataset.cpdfTip = t;
    el.removeAttribute('title');
  }
  // The title was the accessible description; the bubble takes over that role
  // while it's parked.
  if (!el.hasAttribute('aria-describedby')) {
    el.setAttribute('aria-describedby', 'cpdf-tooltip');
    el.dataset.cpdfTipDesc = '1';
  }
}

function restore(el: HTMLElement) {
  const t = el.dataset.cpdfTip;
  delete el.dataset.cpdfTip;
  if (el.dataset.cpdfTipDesc) {
    el.removeAttribute('aria-describedby');
    delete el.dataset.cpdfTipDesc;
  }
  // React may have set a newer title meanwhile — that one wins.
  if (t && !el.hasAttribute('title')) el.setAttribute('title', t);
}

function place(el: HTMLElement, b: HTMLDivElement) {
  const r = el.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  b.style.left = '0px';
  b.style.top = '0px';
  const w = b.offsetWidth;
  const h = b.offsetHeight;
  // Below by default; above when there's no room (e.g. the bottom status bar).
  let top = r.bottom + GAP;
  if (top + h > vh - 4) top = r.top - GAP - h;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(4, Math.min(left, vw - w - 4));
  b.style.left = `${Math.round(left)}px`;
  b.style.top = `${Math.round(Math.max(4, top))}px`;
}

function show(el: HTMLElement) {
  if (!el.isConnected) return;
  const text = textOf(el);
  if (!text) return;
  if (owner && owner !== el) restore(owner);
  owner = el;
  park(el);
  const b = bubble();
  b.textContent = keyLabel(text);
  b.hidden = false;
  place(el, b);
}

function hide() {
  window.clearTimeout(timer);
  if (owner) restore(owner);
  if (tip && !tip.hidden) {
    tip.hidden = true;
    lastHidden = Date.now();
  }
  owner = null;
}

function schedule(el: HTMLElement, immediate: boolean) {
  window.clearTimeout(timer);
  // Park the title right away so the native tooltip never races ours.
  if (owner && owner !== el) hide();
  owner = el;
  park(el);
  const warm = Date.now() - lastHidden < WARM_MS;
  if (immediate || warm) show(el);
  else timer = window.setTimeout(() => owner === el && show(el), SHOW_DELAY);
}

function titled(t: EventTarget | null): HTMLElement | null {
  if (!(t instanceof Element)) return null;
  const el = t.closest<HTMLElement>('[title], [data-cpdf-tip]');
  return el && textOf(el) ? el : null;
}

let installed = false;

export function installTooltips(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    if (tip && e.target instanceof Node && tip.contains(e.target)) return; // hovering the bubble
    const el = titled(e.target);
    if (el === owner) return;
    if (!el) {
      if (owner) hide();
      return;
    }
    schedule(el, false);
  });
  document.addEventListener('pointerout', (e) => {
    if (!owner) return;
    const to = e.relatedTarget;
    if (to instanceof Node && (owner.contains(to) || (tip && tip.contains(to)))) return;
    if (e.target instanceof Node && owner.contains(e.target)) hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = titled(e.target);
    if (!el) return;
    let kb = false;
    try {
      kb = el.matches(':focus-visible');
    } catch {
      /* old engines */
    }
    if (kb) schedule(el, true);
  });
  document.addEventListener('focusout', (e) => {
    if (owner && e.target === owner) hide();
  });
  // Any press, scroll, or Escape dismisses (the control may be about to change).
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('wheel', hide, { capture: true, passive: true });
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && tip && !tip.hidden) hide();
    },
    true,
  );
}
