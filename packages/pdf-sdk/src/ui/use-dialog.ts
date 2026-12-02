// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * ONE modal-dialog behaviour for every dialog in the SDK and the host app
 * (WAI-ARIA dialog pattern, WCAG 2.2 focus order / focus visible / no trap):
 *
 *  - focus moves IN on open — to `[data-autofocus]`, else the first field
 *    (input/select/textarea), else the first button that is NOT the dialog's
 *    primary/destructive action (`[data-dialog-primary]`, `.…--danger`), so a
 *    stray Enter can never sign / delete / apply;
 *  - Tab / ⇧Tab cycle inside the dialog;
 *  - Escape closes (or asks first, via `onEscape`) — handled in the capture
 *    phase and stopped there, so the editor underneath never also sees it;
 *  - focus is RESTORED to the opener on close. A menu item that opened the
 *    dialog is gone by then, so the opener falls back to the menu trigger
 *    (`data-focus-return` / `aria-haspopup` owner) or a caller-supplied target.
 *
 * Nested dialogs (a confirm over Organize) stack: only the topmost one handles
 * keys, and each restores focus to whatever was focused when it opened.
 */
import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const stack: symbol[] = [];

/** Focus that should be restored when a dialog closes. Menus record their
 *  trigger here right before running an item, since the item itself unmounts. */
let pendingReturn: { el: HTMLElement; at: number } | null = null;
export function setFocusReturn(el: HTMLElement | null): void {
  pendingReturn = el ? { el, at: Date.now() } : null;
}
/** The recorded return target, if recorded just now (a stale one from a menu
 *  command that opened nothing must not hijack a later dialog). */
function takeFocusReturn(): HTMLElement | null {
  const p = pendingReturn;
  pendingReturn = null;
  return p && Date.now() - p.at < 1500 && p.el.isConnected ? p.el : null;
}

function visible(el: HTMLElement): boolean {
  return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
}

export function focusablesIn(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(visible);
}

function initialTarget(root: HTMLElement): HTMLElement | null {
  const explicit = root.querySelector<HTMLElement>('[data-autofocus]');
  if (explicit && visible(explicit)) return explicit;
  const all = focusablesIn(root);
  const field = all.find((el) => el.matches('input:not([type="file"]):not([type="checkbox"]):not([type="radio"]), select, textarea'));
  if (field) return field;
  const isRisky = (el: HTMLElement) =>
    el.hasAttribute('data-dialog-primary') || /--danger|--primary/.test(el.className);
  return all.find((el) => !isRisky(el)) ?? all[0] ?? null;
}

export interface ModalDialogOptions {
  /** Called on Escape and by the host's own close buttons. */
  onClose: () => void;
  /** Escape handler when it should NOT simply close (e.g. "discard changes?").
   *  Defaults to `onClose`. */
  onEscape?: () => void;
  /** While true, Escape is ignored (an operation is running). */
  busy?: boolean;
  /** Element to focus first (overrides the automatic choice). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Where focus goes on close when the opener is gone. */
  returnFocus?: () => HTMLElement | null | undefined;
}

export function useModalDialog(ref: RefObject<HTMLElement | null>, opts: ModalDialogOptions): void {
  // Latest options without re-running the mount effect (callers pass inline
  // arrows; re-running would yank focus mid-interaction).
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const id = Symbol('dialog');
    stack.push(id);
    const active = document.activeElement as HTMLElement | null;
    // A dialog opened from a menu item: the item is about to unmount, so prefer
    // the trigger the menu recorded. Otherwise the element that had focus.
    let opener: HTMLElement | null = takeFocusReturn() ?? (active && active !== document.body ? active : null);
    const menuTrigger = (el: HTMLElement | null): HTMLElement | null => {
      const menu = el?.closest<HTMLElement>('[role="menu"]');
      const owner = menu?.parentElement?.querySelector<HTMLElement>('[aria-haspopup]');
      return owner ?? null;
    };
    if (opener && opener.closest('[role="menu"]')) opener = menuTrigger(opener) ?? opener;

    const focusIn = () => {
      const root = ref.current;
      if (!root) return;
      const target = optsRef.current.initialFocus?.current ?? initialTarget(root);
      if (target) target.focus();
      else {
        if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
        root.focus();
      }
    };
    focusIn();
    // Content may render a frame later (lazy panels) — retry once if focus
    // didn't land inside.
    const raf = requestAnimationFrame(() => {
      if (ref.current && !ref.current.contains(document.activeElement)) focusIn();
    });

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id) return; // only the topmost dialog
      const root = ref.current;
      if (!root) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (optsRef.current.busy) return;
        (optsRef.current.onEscape ?? optsRef.current.onClose)();
        return;
      }
      if (e.key !== 'Tab') return;
      const f = focusablesIn(root);
      if (!f.length) { e.preventDefault(); return; }
      const first = f[0];
      const last = f[f.length - 1];
      const cur = document.activeElement as HTMLElement | null;
      if (!cur || !root.contains(cur)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && cur === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && cur === last) {
        e.preventDefault();
        first.focus();
      }
    };
    // Capture phase: runs before the editor's window-level shortcut handlers.
    window.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
      const i = stack.indexOf(id);
      if (i >= 0) stack.splice(i, 1);
      const target =
        opener && opener.isConnected ? opener : optsRef.current.returnFocus?.() ?? null;
      // After React commits the close. Don't steal focus from a follow-up
      // dialog the close itself opened (e.g. Certify → signature pad).
      setTimeout(() => {
        const cur = document.activeElement as HTMLElement | null;
        if (cur && cur !== document.body && cur.closest('[role="dialog"], [role="alertdialog"]')) return;
        if (target && target.isConnected) target.focus();
      }, 0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** True while any modal dialog from this hook is open (editor shortcuts skip). */
export function isModalOpen(): boolean {
  return stack.length > 0;
}
