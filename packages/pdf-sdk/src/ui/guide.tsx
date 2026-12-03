// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Inline guidance for multi-step tools (Acrobat / modern-SaaS style — never a
 * blocking tour): a short numbered step list with the current step marked, a
 * one-line hint saying exactly what to do next (announced politely), an
 * optional looping micro-demo, and a success state with the next actions.
 *
 * The hint + demo are "first use" help: they disappear once the tool has
 * succeeded once (or the user taps "Got it"), remembered per tool in
 * localStorage (best-effort — private windows just show it again).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { GuideDemo, Illustration, type DemoName, type IllustrationName } from './illustrations';

const KEY = (id: string) => `cpdf-guide-done:${id}`;
const EVT = 'cpdf-guide-change';

export function guideSeen(id: string): boolean {
  try { return localStorage.getItem(KEY(id)) === '1'; } catch { return false; }
}
/** Mark a tool's first-use help as done (after its first success). */
export function markGuideDone(id: string): void {
  try { localStorage.setItem(KEY(id), '1'); } catch { /* storage blocked */ }
  try { window.dispatchEvent(new CustomEvent(EVT, { detail: id })); } catch { /* SSR */ }
}

function useSeen(id: string): [boolean, () => void] {
  const [seen, setSeen] = useState(() => guideSeen(id));
  useEffect(() => {
    setSeen(guideSeen(id));
    const on = (e: Event) => { if ((e as CustomEvent).detail === id) setSeen(guideSeen(id)); };
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, [id]);
  return [seen, () => markGuideDone(id)];
}

export interface GuideProps {
  /** Stable tool id — keys the "seen" memory. */
  id: string;
  /** Step labels (short, active voice). */
  steps?: string[];
  /** 0-based current step. */
  current?: number;
  /** What to do right now. Always shown while it's the current instruction
   *  unless `firstUseOnly` and the tool has already succeeded once. */
  hint?: ReactNode;
  /** Hide the hint + demo after the first success / "Got it". Default true. */
  firstUseOnly?: boolean;
  demo?: DemoName;
  illustration?: IllustrationName;
  /** Success content (replaces the hint) — e.g. "Form saved — 12 fields". */
  done?: ReactNode;
}

export function Guide({ id, steps, current = 0, hint, firstUseOnly = true, demo, illustration, done }: GuideProps) {
  const [seen, dismiss] = useSeen(id);
  const showHelp = !done && !!hint && !(firstUseOnly && seen);
  const stepText = steps && steps.length ? `Step ${Math.min(current, steps.length - 1) + 1} of ${steps.length}: ${steps[Math.min(current, steps.length - 1)]}` : '';
  return (
    <div className="cpdf__guide" data-guide={id} data-step={current}>
      {steps && steps.length > 0 && (
        <ol className="cpdf__guide-steps" aria-label="Steps">
          {steps.map((s, i) => (
            <li key={s} aria-current={i === current ? 'step' : undefined} data-state={i < current ? 'done' : i === current ? 'current' : 'todo'}>
              <span className="cpdf__guide-num" aria-hidden="true">{i < current ? '✓' : i + 1}</span>
              <span className="cpdf__guide-label">{s}</span>
            </li>
          ))}
        </ol>
      )}
      {/* One polite live region: the step change + the hint / success line. */}
      <div className="cpdf__guide-live" aria-live="polite" role="status">
        {done ? (
          <div className="cpdf__guide-done" data-testid={`guide-done-${id}`}>
            <Illustration name="success" size={40} className="cpdf__guide-check" />
            <div className="cpdf__guide-done-body">{done}</div>
          </div>
        ) : showHelp ? (
          <div className="cpdf__guide-hint" data-testid={`guide-hint-${id}`}>
            {stepText && <span className="cpdf__sr-only">{stepText}. </span>}
            <div className="cpdf__guide-hint-row">
              {illustration && !demo && <Illustration name={illustration} size={56} />}
              <p className="cpdf__guide-text">{hint}</p>
              <button type="button" className="cpdf__guide-x" onClick={dismiss} aria-label="Got it, hide this tip" title="Hide this tip">Got it</button>
            </div>
            {demo && <GuideDemo name={demo} />}
          </div>
        ) : hint ? (
          // After first use: the instruction stays as one compact line.
          <p className="cpdf__guide-text cpdf__guide-text--compact">{stepText && <span className="cpdf__sr-only">{stepText}. </span>}{hint}</p>
        ) : stepText ? <span className="cpdf__sr-only">{stepText}</span> : null}
      </div>
    </div>
  );
}

/** Empty state: illustration + title + one line saying exactly what to do. */
export function EmptyState({ illustration, title, hint, children, testId }: { illustration: IllustrationName; title: ReactNode; hint?: ReactNode; children?: ReactNode; testId?: string }) {
  return (
    <div className="cpdf__empty" data-testid={testId}>
      <Illustration name={illustration} size={104} />
      <span className="cpdf__empty-title">{title}</span>
      {hint && <span className="cpdf__empty-hint">{hint}</span>}
      {children}
    </div>
  );
}
