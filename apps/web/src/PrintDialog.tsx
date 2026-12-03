// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useRef, useState } from 'react';
import { Icon, useModalDialog } from '@casualoffice/pdf';
import { parsePageRange } from '@casualoffice/pdf/tools/pageedit-util';

export type PrintRangeKind = 'all' | 'current' | 'range';
export interface PrintChoice {
  /** 1-based pages in print order. */
  pages: number[];
  perSheet: 1 | 2 | 4;
  scale: 'fit' | 'actual';
  paper: 'a4' | 'letter';
  annotations: boolean;
}

/** The usual paper for the user's locale: Letter in the Americas' Letter
 *  countries (US, Canada, Mexico, …), A4 everywhere else. */
export function defaultPaper(locale = typeof navigator !== 'undefined' ? navigator.language : 'en-GB'): 'a4' | 'letter' {
  return /-(US|CA|MX|PH|CL|CO|VE|GT|CR|PA|DO|PR|SV|NI|HN)\b/i.test(locale) ? 'letter' : 'a4';
}

/**
 * Print with options: which pages, pages per sheet, fit / actual size, paper
 * and whether comments print. The app builds a print-ready PDF from the choice
 * (pdf-lib, on the device) and hands it to the browser's / desktop's print.
 */
export function PrintDialog({
  pageCount,
  currentPage,
  busy,
  error,
  onPrint,
  onSave,
  onClose,
}: {
  pageCount: number;
  /** 1-based. */
  currentPage: number;
  busy: boolean;
  error: string | null;
  onPrint: (c: PrintChoice) => void;
  onSave: (c: PrintChoice) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, { onClose, busy });
  const [kind, setKind] = useState<PrintRangeKind>('all');
  const [range, setRange] = useState(pageCount > 1 ? `1-${pageCount}` : '1');
  const [perSheet, setPerSheet] = useState<1 | 2 | 4>(1);
  const [scale, setScale] = useState<'fit' | 'actual'>('fit');
  const [paper, setPaper] = useState<'a4' | 'letter'>(() => defaultPaper());
  const [annotations, setAnnotations] = useState(true);

  const pages = useMemo((): { list: number[] | null; err: string | null } => {
    if (kind === 'all') return { list: Array.from({ length: pageCount }, (_, i) => i + 1), err: null };
    if (kind === 'current') return { list: [currentPage], err: null };
    try { return { list: parsePageRange(range, pageCount), err: null }; } catch (e) { return { list: null, err: (e as Error).message }; }
  }, [kind, range, pageCount, currentPage]);
  const effScale = perSheet > 1 ? 'fit' : scale;
  const sheets = pages.list ? Math.ceil(pages.list.length / perSheet) : 0;
  const choice = (): PrintChoice | null => (pages.list ? { pages: pages.list, perSheet, scale: effScale, paper, annotations } : null);
  const go = (fn: (c: PrintChoice) => void) => { const c = choice(); if (c) fn(c); };

  return (
    <div className="dialog__scrim" role="presentation" onClick={() => !busy && onClose()}>
      <div
        ref={ref}
        className="dialog dialog--form printdlg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="printdlg-title"
        aria-busy={busy || undefined}
        data-testid="print-dialog"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type === 'text') { e.preventDefault(); go(onPrint); } }}
      >
        <div className="signdlg__head">
          <Icon name="print" size={22} />
          <h2 className="dialog__title" id="printdlg-title" style={{ margin: 0 }}>Print</h2>
        </div>

        <fieldset className="signdlg__identity">
          <legend>Pages</legend>
          <label className="signdlg__radio">
            <input type="radio" name="print-pages" checked={kind === 'all'} disabled={busy} onChange={() => setKind('all')} />
            <span>All pages <em>{pageCount} page{pageCount === 1 ? '' : 's'}</em></span>
          </label>
          <label className="signdlg__radio">
            <input type="radio" name="print-pages" checked={kind === 'current'} disabled={busy} onChange={() => setKind('current')} />
            <span>Current page <em>Page {currentPage}</em></span>
          </label>
          <label className="signdlg__radio printdlg__range">
            <input type="radio" name="print-pages" checked={kind === 'range'} disabled={busy} onChange={() => setKind('range')} />
            <span>Pages</span>
            <input
              type="text"
              inputMode="numeric"
              aria-label="Page range, for example 1-3, 5"
              placeholder="e.g. 1-3, 5"
              value={range}
              disabled={busy}
              aria-invalid={kind === 'range' && !!pages.err}
              aria-describedby={kind === 'range' && pages.err ? 'printdlg-rangeerr' : undefined}
              onClick={() => setKind('range')}
              onChange={(e) => { setKind('range'); setRange(e.target.value); }}
            />
          </label>
          {kind === 'range' && pages.err && <p className="signdlg__error" id="printdlg-rangeerr" role="alert">{pages.err}</p>}
        </fieldset>

        <div className="printdlg__row">
          <label className="signdlg__field">
            Pages per sheet
            <select aria-label="Pages per sheet" value={perSheet} disabled={busy} onChange={(e) => setPerSheet(Number(e.target.value) as 1 | 2 | 4)}>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={4}>4</option>
            </select>
          </label>
          <label className="signdlg__field">
            Paper
            <select aria-label="Paper" value={paper} disabled={busy || (perSheet === 1 && scale === 'actual')} onChange={(e) => setPaper(e.target.value as 'a4' | 'letter')}>
              <option value="a4">A4</option>
              <option value="letter">Letter</option>
            </select>
          </label>
        </div>

        <fieldset className="signdlg__identity">
          <legend>Size</legend>
          <label className="signdlg__radio">
            <input type="radio" name="print-scale" checked={effScale === 'fit'} disabled={busy} onChange={() => setScale('fit')} />
            <span>Fit to paper</span>
          </label>
          <label className="signdlg__radio">
            <input type="radio" name="print-scale" checked={effScale === 'actual'} disabled={busy || perSheet > 1} onChange={() => setScale('actual')} />
            <span>Actual size <em>{perSheet > 1 ? 'Not available with several pages per sheet — they’re scaled to fit.' : 'Each page at 100 %, on a sheet its own size.'}</em></span>
          </label>
        </fieldset>

        <label className="restrictdlg__perm printdlg__check">
          <input type="checkbox" checked={annotations} disabled={busy} onChange={(e) => setAnnotations(e.target.checked)} />
          <span>Print comments and markups</span>
        </label>

        <p className="printdlg__summary" aria-live="polite" data-testid="print-summary">
          {pages.list ? `${pages.list.length} page${pages.list.length === 1 ? '' : 's'} on ${sheets} sheet${sheets === 1 ? '' : 's'}` : 'Fix the page range to continue.'}
        </p>
        {error && <p className="signdlg__error" role="alert">{error}</p>}

        <div className="signdlg__actions">
          <button type="button" className="signdlg__btn signdlg__btn--primary" data-autofocus disabled={busy || !pages.list} onClick={() => go(onPrint)}>
            {busy ? 'Preparing…' : 'Print'}
          </button>
          <button type="button" className="signdlg__btn" disabled={busy || !pages.list} onClick={() => go(onSave)}>
            Save as print-ready PDF
          </button>
          <button type="button" className="signdlg__btn" disabled={busy} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
