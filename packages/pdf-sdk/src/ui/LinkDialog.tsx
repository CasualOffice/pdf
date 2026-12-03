// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Add / Edit link (Acrobat "Create Link"): where the link goes — a web address
 * (validated; https:// added when left out), a page in this document (with how
 * to show it), or an email address. Shared modal behaviour (focus in/out, Tab
 * cycle, Escape) from use-dialog; errors are announced and tied to their field.
 */
import { useId, useRef, useState, type FormEvent } from 'react';
import { useModalDialog } from './use-dialog';
import { buildLinkTarget, type LinkFit, type LinkKind, type LinkSpec, type LinkTarget } from '../tools/links';

const KINDS: { id: LinkKind; label: string }[] = [
  { id: 'web', label: 'Web address' },
  { id: 'page', label: 'Page in this file' },
  { id: 'email', label: 'Email' },
];
const FITS: { id: LinkFit; label: string }[] = [
  { id: 'page', label: 'Whole page' },
  { id: 'width', label: 'Page width' },
  { id: 'xyz', label: 'Top of page, keep zoom' },
];

export function LinkDialog({
  editing,
  initial,
  pageCount,
  currentPage,
  pageTop,
  onSubmit,
  onCancel,
  onRemove,
}: {
  /** Editing an existing link (title + Remove button) vs. adding one. */
  editing: boolean;
  initial?: LinkSpec;
  pageCount: number;
  /** 1-based; the default for a new page link. */
  currentPage: number;
  pageTop: (pageIndex: number) => number;
  onSubmit: (target: LinkTarget) => void;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const uid = useId();
  const [kind, setKind] = useState<LinkKind>(initial?.kind ?? 'web');
  const [url, setUrl] = useState(initial?.kind === 'web' ? initial.url ?? '' : '');
  const [page, setPage] = useState(String(initial?.kind === 'page' ? initial.page ?? currentPage : currentPage < pageCount ? currentPage + 1 : 1));
  const [fit, setFit] = useState<LinkFit>(initial?.kind === 'page' ? initial.fit ?? 'page' : 'page');
  const [email, setEmail] = useState(initial?.kind === 'email' ? initial.email ?? '' : '');
  const [subject, setSubject] = useState(initial?.kind === 'email' ? initial.subject ?? '' : '');
  const [error, setError] = useState<string | null>(null);
  useModalDialog(ref, { onClose: onCancel, initialFocus: firstRef });

  const pick = (k: LinkKind) => {
    setKind(k);
    setError(null);
    // Focus the new first field after it renders.
    requestAnimationFrame(() => ref.current?.querySelector<HTMLInputElement>('[data-first-field]')?.focus());
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const spec: LinkSpec = kind === 'web' ? { kind, url } : kind === 'email' ? { kind, email, subject } : { kind, page: Number(page), fit };
    const r = buildLinkTarget(spec, pageCount, pageTop);
    if (!r.ok) {
      setError(r.error);
      requestAnimationFrame(() => ref.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    onSubmit(r.value);
  };
  const errId = `${uid}-err`;
  const fieldProps = (first: boolean) => ({
    'aria-invalid': first && !!error ? true : undefined,
    'aria-describedby': [first && error ? errId : '', kind !== 'email' ? `${uid}-hint` : ''].filter(Boolean).join(' ') || undefined,
    'data-first-field': first ? '' : undefined,
  });

  return (
    <div className="cpdf__scrim" role="presentation" onClick={onCancel}>
      <form
        ref={ref}
        className="cpdf__confirm cpdf__linkdlg"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-title`}
        data-testid="link-dialog"
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        noValidate
      >
        <div className="cpdf__confirm-head">
          <h2 className="cpdf__confirm-title" id={`${uid}-title`}>{editing ? 'Edit link' : 'Add link'}</h2>
        </div>
        <div className="cpdf__linkkinds" role="radiogroup" aria-label="Link to">
          {KINDS.map((k, i) => (
            <button
              key={k.id}
              type="button"
              role="radio"
              aria-checked={kind === k.id}
              tabIndex={kind === k.id ? 0 : -1}
              className={`cpdf__btn${kind === k.id ? ' cpdf__btn--active' : ''}`}
              onClick={() => pick(k.id)}
              onKeyDown={(e) => {
                const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
                if (!d) return;
                e.preventDefault();
                const next = KINDS[(i + d + KINDS.length) % KINDS.length];
                pick(next.id);
                requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`[role="radio"][aria-checked="true"]`)?.focus());
              }}
            >
              {k.label}
            </button>
          ))}
        </div>
        <div className="cpdf__linkfields">
          {kind === 'web' && (
            <div className="cpdf__field">
              <label className="cpdf__field-label" htmlFor={`${uid}-web`}>Web address</label>
              <input
                ref={firstRef}
                id={`${uid}-web`}
                className="cpdf__sign-input"
                type="url"
                inputMode="url"
                autoComplete="url"
                spellCheck={false}
                placeholder="https://example.com"
                value={url}
                onChange={(e) => { setUrl(e.target.value); setError(null); }}
                {...fieldProps(true)}
              />
              <span className="cpdf__linkhint" id={`${uid}-hint`}>https:// is added if you leave it out.</span>
            </div>
          )}
          {kind === 'page' && (
            <div className="cpdf__linkrow">
              <div className="cpdf__field">
                <label className="cpdf__field-label" htmlFor={`${uid}-page`}>Page</label>
                <input
                  ref={firstRef}
                  id={`${uid}-page`}
                  className="cpdf__sign-input"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={pageCount}
                  value={page}
                  onChange={(e) => { setPage(e.target.value); setError(null); }}
                  {...fieldProps(true)}
                />
                <span className="cpdf__linkhint" id={`${uid}-hint`}>of {pageCount}</span>
              </div>
              <div className="cpdf__field">
                <label className="cpdf__field-label" htmlFor={`${uid}-fit`}>Show</label>
                <select id={`${uid}-fit`} className="cpdf__sign-input" value={fit} onChange={(e) => setFit(e.target.value as LinkFit)}>
                  {FITS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                </select>
              </div>
            </div>
          )}
          {kind === 'email' && (
            <>
              <div className="cpdf__field">
                <label className="cpdf__field-label" htmlFor={`${uid}-email`}>Email address</label>
                <input
                  ref={firstRef}
                  id={`${uid}-email`}
                  className="cpdf__sign-input"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  spellCheck={false}
                  placeholder="name@example.com"
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); setError(null); }}
                  {...fieldProps(true)}
                />
              </div>
              <div className="cpdf__field">
                <label className="cpdf__field-label" htmlFor={`${uid}-subj`}>Subject (optional)</label>
                <input id={`${uid}-subj`} className="cpdf__sign-input" type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
              </div>
            </>
          )}
          {error && (
            <p className="cpdf__linkerr" id={errId} role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="cpdf__confirm-acts">
          {editing && onRemove && (
            <button type="button" className="cpdf__btn cpdf__btn--danger cpdf__linkremove" onClick={onRemove}>
              Remove link
            </button>
          )}
          <button type="button" className="cpdf__btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="cpdf__btn cpdf__btn--primary" data-dialog-primary>
            {editing ? 'Save' : 'Add link'}
          </button>
        </div>
      </form>
    </div>
  );
}
