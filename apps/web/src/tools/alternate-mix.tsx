// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useId, useRef, useState } from 'react';
import { loadPdf } from '@casualoffice/pdf/tools/pageedit-util';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, ResultBox, StructureNotes, useDocumentBytes } from './pageedit-ui';
import { CancellableProgress, plural, useToolRun } from './run-ui';

/**
 * Alternate & mix — interleave pages: this document with a second PDF, or the
 * two halves of one duplex scan (all fronts, then all backs). Each side can be
 * reversed (a stack of backs scanned upside-down comes out last-page-first).
 */

type Source = 'duplex' | 'other';

function AlternateMixPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const uid = useId();
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [source, setSource] = useState<Source>('duplex');
  const [other, setOther] = useState<{ name: string; bytes: Uint8Array; pages: number } | null>(null);
  const [otherError, setOtherError] = useState<string | null>(null);
  const [reverseA, setReverseA] = useState(false);
  const [reverseB, setReverseB] = useState(true);
  const [takeA, setTakeA] = useState('1');
  const [takeB, setTakeB] = useState('1');
  const fileRef = useRef<HTMLInputElement>(null);
  const run = useToolRun<{ bytes: Uint8Array; pageCount: number; fromA: number; fromB: number; notes?: string[] }>(signal, setBusy, 'The pages couldn’t be mixed.');

  const pickOther = async (f: File | undefined) => {
    setOtherError(null);
    if (!f) return;
    try {
      const b = new Uint8Array(await f.arrayBuffer());
      const d = await loadPdf(b);
      setOther({ name: f.name, bytes: b, pages: d.getPageCount() });
    } catch (e) {
      setOther(null);
      setOtherError(`“${f.name}” couldn’t be opened: ${e instanceof Error ? e.message : 'it may not be a PDF.'}`);
    }
  };

  const n = (s: string) => (/^\d+$/.test(s.trim()) && Number(s) >= 1 && Number(s) <= 50 ? Number(s) : null);
  const ta = n(takeA), tb = n(takeB);
  const fieldError = ta == null || tb == null ? 'Pages per turn must be a whole number from 1 to 50.' : null;
  const aLabel = source === 'duplex' ? 'Fronts (first half)' : 'This document';
  const bLabel = source === 'duplex' ? 'Backs (second half)' : other ? other.name : 'Second PDF';
  const ready = !!bytes && !fieldError && (source === 'duplex' ? ctx.pageCount >= 2 : !!other);

  const apply = () => {
    if (!ready || !bytes) return;
    void run.start('Mixing pages…', async () => {
      const e = await import('@casualoffice/pdf/tools/pages-mix');
      return e.alternateMix(bytes, source === 'other' ? other!.bytes : null, { reverseA, reverseB, takeA: ta!, takeB: tb! });
    });
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;
  if (run.phase === 'done' && run.result) {
    const r = run.result;
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={r.bytes} fileName={`${ctx.baseName}-mixed.pdf`} onReset={run.reset}>
          <span data-testid="mix-result">Mixed {plural(r.fromA, 'page')} from {aLabel.toLowerCase()} with {plural(r.fromB, 'page')} from {source === 'duplex' ? 'the backs' : bLabel} — {plural(r.pageCount, 'page')} in all.</span>
          <StructureNotes notes={r.notes} />
        </ResultBox>
      </div>
    );
  }
  const working = run.phase === 'working';
  return (
    <div className="tool-panel">
      <fieldset className="pe-fieldset" disabled={working}>
        <legend className="pe-legend">What to mix</legend>
        <div className="tool-options">
          <label className="tool-option">
            <span className="pe-radio"><input type="radio" name={`${uid}-src`} checked={source === 'duplex'} onChange={() => { setSource('duplex'); setReverseB(true); }} /> <strong>A double-sided scan in this file</strong></span>
            <span className="pe-muted">All fronts first, then all backs — put them back in reading order.</span>
            <span className="tool-option__badge">Most common</span>
          </label>
          <label className="tool-option">
            <span className="pe-radio"><input type="radio" name={`${uid}-src`} checked={source === 'other'} onChange={() => { setSource('other'); setReverseB(false); }} /> <strong>This document with another PDF</strong></span>
            <span className="pe-muted">Take pages from each file in turn.</span>
          </label>
        </div>
      </fieldset>
      {source === 'duplex' && ctx.pageCount < 2 && <p className="pe-warn" role="note">This document has only one page, so there’s nothing to mix.</p>}
      {source === 'other' && (
        <div className="pe-row" style={{ alignItems: 'center' }}>
          <button type="button" className="signdlg__btn" onClick={() => fileRef.current?.click()} disabled={working}>{other ? 'Choose a different PDF…' : 'Choose a PDF…'}</button>
          {other && <span className="pe-muted" data-testid="mix-other">{other.name} — {plural(other.pages, 'page')}</span>}
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden data-testid="mix-file" onChange={(e) => { void pickOther(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      )}
      {otherError && <ErrorBox message={otherError} />}
      <fieldset className="pe-fieldset" disabled={working}>
        <legend className="pe-legend">Order</legend>
        <div className="pe-grid2">
          <label className="pe-check"><input type="checkbox" checked={reverseA} onChange={(e) => setReverseA(e.target.checked)} /> Reverse {aLabel.toLowerCase()}</label>
          <label className="pe-check"><input type="checkbox" checked={reverseB} onChange={(e) => setReverseB(e.target.checked)} /> Reverse {source === 'duplex' ? 'backs (scanned last page first)' : 'the second PDF'}</label>
          <label className="pe-field"><span className="pe-label">Pages per turn — {aLabel.toLowerCase()}</span><input className="pe-input" type="number" min={1} max={50} value={takeA} onChange={(e) => setTakeA(e.target.value)} /></label>
          <label className="pe-field"><span className="pe-label">Pages per turn — {source === 'duplex' ? 'backs' : 'second PDF'}</span><input className="pe-input" type="number" min={1} max={50} value={takeB} onChange={(e) => setTakeB(e.target.value)} /></label>
        </div>
        <p className="pe-hint">If one side has more pages, the extra pages go at the end.</p>
      </fieldset>
      {fieldError && <p className="pe-field-error" role="alert">{fieldError}</p>}
      {run.error && <ErrorBox message={run.error} onRetry={apply} />}
      {run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={() => ctx.close()} disabled={working}>Close</button>
        <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!ready || working} onClick={apply}>Mix pages</button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'alternate-mix',
  title: 'Alternate & mix',
  description: 'Interleave two PDFs, or fix the page order of a double-sided scan',
  icon: 'layers',
  category: 'organize',
  Panel: AlternateMixPanel,
};
