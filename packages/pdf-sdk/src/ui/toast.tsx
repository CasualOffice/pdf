// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * ONE notification system for the whole product (SDK + host app + tools hub).
 *
 * `notify(message, opts)` from anywhere; a single `<Toaster/>` renders the
 * stack. The viewer mounts one automatically, and a host may mount its own (e.g.
 * on a welcome screen with no viewer) — only the FIRST mounted toaster renders,
 * so two never show the same toast twice.
 *
 * Behaviour (WCAG 2.2): a persistent `role="status"` live region (polite) so
 * screen readers announce each toast; errors are `role="alert"`. Auto-dismiss
 * (5 s, 8 s with an action) pauses while hovered or focused (SC 2.2.1), and
 * every toast has a Close button. An optional action ("Undo", "Show") runs and
 * dismisses the toast.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from './icons';

export type ToastKind = 'success' | 'info' | 'error';
export interface ToastAction {
  label: string;
  onClick: () => void;
  /** For an action that is only right while nothing else has happened (an
   *  "Undo" of one named step): checked while the toast shows and again on
   *  click. Once false the button is disabled — it never undoes something else. */
  valid?: () => boolean;
  /** Tooltip / reason shown when `valid()` turns false. */
  invalidReason?: string;
}
export interface ToastOptions {
  kind?: ToastKind;
  action?: ToastAction;
  /** Milliseconds before auto-dismiss; 0 keeps it until closed. */
  duration?: number;
  /** Test hook placed on the message element. */
  testId?: string;
}
export interface Toast extends Required<Pick<ToastOptions, 'kind' | 'duration'>> {
  id: number;
  message: string;
  action?: ToastAction;
  testId?: string;
}
export type Notify = (message: string, opts?: ToastOptions) => number;

const MAX_VISIBLE = 3;
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => toasts;

/** Show a toast. Returns its id (for {@link dismissToast}). */
export const notify: Notify = (message, opts = {}) => {
  const kind = opts.kind ?? 'success';
  const t: Toast = {
    id: nextId++,
    message,
    kind,
    action: opts.action,
    testId: opts.testId,
    duration: opts.duration ?? (kind === 'error' ? 10_000 : opts.action ? 8_000 : 5_000),
  };
  toasts = [...toasts, t].slice(-MAX_VISIBLE);
  emit();
  return t.id;
};

export function dismissToast(id: number): void {
  if (!toasts.some((t) => t.id === id)) return;
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

// First-mounted-wins: hosts and the viewer can both mount a <Toaster/>.
const mounted: number[] = [];
let toasterSeq = 0;
const mountListeners = new Set<() => void>();

function ToastItem({ t }: { t: Toast }) {
  const [paused, setPaused] = useState(false);
  const check = t.action?.valid;
  const [actionOk, setActionOk] = useState(() => !check || check());
  useEffect(() => {
    if (!check) return;
    const tick = () => setActionOk(check());
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [check]);
  const remaining = useRef(t.duration);
  useEffect(() => {
    if (!t.duration || paused) return;
    const started = Date.now();
    const timer = window.setTimeout(() => dismissToast(t.id), remaining.current);
    return () => { window.clearTimeout(timer); remaining.current -= Date.now() - started; };
  }, [t.id, t.duration, paused]);
  return (
    <div
      className="cpdf-toast"
      data-kind={t.kind}
      role={t.kind === 'error' ? 'alert' : undefined}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon name={t.kind === 'error' ? 'warning' : t.kind === 'info' ? 'info' : 'check'} size={18} />
      <span className="cpdf-toast__msg" data-testid={t.testId}>{t.message}</span>
      {t.action && (
        <button
          type="button"
          className="cpdf-toast__action"
          disabled={!actionOk}
          aria-disabled={!actionOk}
          title={!actionOk ? (t.action.invalidReason ?? 'Other changes were made since — use Undo (⌘Z) to step back') : undefined}
          data-testid={t.testId ? `${t.testId}-action` : undefined}
          onClick={() => {
            if (t.action!.valid && !t.action!.valid()) { setActionOk(false); return; }
            dismissToast(t.id);
            t.action!.onClick();
          }}
        >
          {t.action.label}
        </button>
      )}
      <button type="button" className="cpdf-toast__close" aria-label="Dismiss notification" onClick={() => dismissToast(t.id)}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

export function Toaster() {
  const list = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [self] = useState(() => ++toasterSeq);
  const [, force] = useState(0);
  useEffect(() => {
    mounted.push(self);
    const l = () => force((n) => n + 1);
    mountListeners.add(l);
    mountListeners.forEach((f) => f());
    return () => {
      mounted.splice(mounted.indexOf(self), 1);
      mountListeners.delete(l);
      mountListeners.forEach((f) => f());
    };
  }, [self]);
  if (mounted[0] !== self) return null;
  return (
    <div className="cpdf-toaster" role="status" aria-live="polite" aria-label="Notifications">
      {list.map((t) => <ToastItem key={t.id} t={t} />)}
    </div>
  );
}
