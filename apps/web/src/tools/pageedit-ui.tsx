// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Small building blocks shared by the page-edit tool panels (crop, rotate,
 * flatten, properties): load the document bytes once, page scope picker,
 * progress / error / result blocks with "Replace in editor" + "Download".
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { parsePageRange } from '@casualoffice/pdf/tools/pageedit-util';
import type { ToolContext } from './types';

/** Plain-language message for anything thrown by an engine. */
export function plainError(e: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const msg = e instanceof Error ? e.message : '';
  if (!msg) return fallback;
  // Engine errors are already written for people; hide raw library/internal ones.
  if (/^(TypeError|RangeError|ReferenceError)|undefined|null|Expected instance|is not a function/i.test(msg)) return fallback;
  return msg;
}

/** Load the current document bytes once (unsaved edits baked in). */
export function useDocumentBytes(ctx: ToolContext): { bytes: Uint8Array | null; error: string | null } {
  const [state, setState] = useState<{ bytes: Uint8Array | null; error: string | null }>({ bytes: null, error: null });
  useEffect(() => {
    let alive = true;
    ctx.getBytes().then(
      (b) => alive && setState({ bytes: b, error: null }),
      (e) => alive && setState({ bytes: null, error: plainError(e, 'The open document couldn’t be read.') }),
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return state;
}

export type Scope = 'current' | 'all' | 'range';

/** 1-based pages for a scope; throws a plain error for a bad range. */
export function resolveScope(scope: Scope, range: string, ctx: ToolContext): number[] {
  if (scope === 'current') return [ctx.currentPage];
  if (scope === 'all') return Array.from({ length: ctx.pageCount }, (_, i) => i + 1);
  return parsePageRange(range, ctx.pageCount);
}

export function ScopePicker({ scope, setScope, range, setRange, ctx, label = 'Apply to', disabled }: {
  scope: Scope; setScope(s: Scope): void; range: string; setRange(r: string): void; ctx: ToolContext; label?: string; disabled?: boolean;
}) {
  const id = useId();
  return (
    <fieldset className="pe-fieldset" disabled={disabled}>
      <legend className="pe-legend">{label}</legend>
      <div className="pe-radios">
        <label className="pe-radio"><input type="radio" name={`${id}-scope`} checked={scope === 'current'} onChange={() => setScope('current')} /> Current page ({ctx.currentPage})</label>
        <label className="pe-radio"><input type="radio" name={`${id}-scope`} checked={scope === 'all'} onChange={() => setScope('all')} /> All pages ({ctx.pageCount})</label>
        <label className="pe-radio"><input type="radio" name={`${id}-scope`} checked={scope === 'range'} onChange={() => setScope('range')} /> Pages</label>
        <input
          className="pe-input pe-input--range"
          aria-label="Page range, for example 1-3, 5"
          placeholder="e.g. 1-3, 5"
          value={range}
          onChange={(e) => { setRange(e.target.value); setScope('range'); }}
          onFocus={() => setScope('range')}
        />
      </div>
    </fieldset>
  );
}

export function Progress({ label, value }: { label: string; value?: number }) {
  return (
    <div className="tool-progress" role="status" aria-live="polite">
      <span>{label}</span>
      <div className="tool-progress__track" aria-hidden="true">
        <span style={{ width: value == null ? '35%' : `${Math.round(value * 100)}%` }} className={value == null ? 'pe-indeterminate' : undefined} />
      </div>
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="tool-error" role="alert">
      {message}
      {onRetry && (
        <>
          {' '}
          <button type="button" className="pe-link" onClick={onRetry}>Try again</button>
        </>
      )}
    </div>
  );
}

/** Result block: what changed + Replace in editor (primary) / Download. */
export function ResultBox({ ctx, bytes, fileName, children, onReset }: {
  ctx: ToolContext; bytes: Uint8Array; fileName: string; children: ReactNode; onReset?: () => void;
}) {
  return (
    <>
      <div className="tool-result" role="status">{children}</div>
      <div className="tool-actions">
        {onReset && <button type="button" className="signdlg__btn" onClick={onReset}>Back</button>}
        <button type="button" className="signdlg__btn" onClick={() => ctx.download(bytes, fileName)}>Download</button>
        <button type="button" className="signdlg__btn signdlg__btn--primary" autoFocus onClick={() => { ctx.replaceDocument(bytes); ctx.close(); }}>
          Replace in editor
        </button>
      </div>
    </>
  );
}

/** What a page tool couldn't carry over (PDF/A claim, tags, signatures…),
 *  in plain language — never silently. */
export function StructureNotes({ notes }: { notes?: string[] }) {
  if (!notes?.length) return null;
  return (
    <ul className="pe-hint" data-testid="structure-notes" style={{ margin: '0.5rem 0 0', paddingLeft: '1.25rem' }}>
      {notes.map((n) => <li key={n}>{n}</li>)}
    </ul>
  );
}

export function SignatureNote({ count }: { count: number }) {
  if (!count) return null;
  return (
    <p className="pe-warn" role="note">
      This document has {count === 1 ? 'a digital signature' : `${count} digital signatures`}. Changing it will make {count === 1 ? 'that signature' : 'them'} invalid.
    </p>
  );
}

export const fmtPages = (pages: number[]): string => {
  if (!pages.length) return 'no pages';
  const runs: string[] = [];
  let a = pages[0], b = pages[0];
  for (const p of [...pages.slice(1), NaN]) {
    if (p === b + 1) { b = p; continue; }
    runs.push(a === b ? `${a}` : `${a}–${b}`);
    a = b = p;
  }
  return `${pages.length === 1 ? 'page' : 'pages'} ${runs.join(', ')}`;
};
