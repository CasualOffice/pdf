// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState } from 'react';
import type { PageShape, RotateFilter } from '@casualoffice/pdf/tools/rotate';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, Progress, ResultBox, SignatureNote, fmtPages, plainError, useDocumentBytes } from './pageedit-ui';
import { parsePageRange, countSignatures, loadPdf } from '@casualoffice/pdf/tools/pageedit-util';

const DIRECTIONS = [
  { delta: 90, label: 'Right 90°', hint: 'Clockwise', recommended: true },
  { delta: -90, label: 'Left 90°', hint: 'Counter-clockwise' },
  { delta: 180, label: '180°', hint: 'Upside down' },
] as const;

function RotatePanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [shapes, setShapes] = useState<PageShape[] | null>(null);
  const [signatures, setSignatures] = useState(0);
  const [delta, setDelta] = useState<number>(90);
  const [filter, setFilter] = useState<RotateFilter>('all');
  const [range, setRange] = useState('');
  const [phase, setPhase] = useState<'idle' | 'working' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ bytes: Uint8Array; rotated: number[] } | null>(null);

  useEffect(() => {
    if (!bytes) return;
    let alive = true;
    (async () => {
      const { readPageShapes } = await import('@casualoffice/pdf/tools/rotate');
      const [s, doc] = await Promise.all([readPageShapes(bytes), loadPdf(bytes)]);
      const sig = await countSignatures(doc);
      if (alive) { setShapes(s); setSignatures(sig); }
    })().catch((e) => alive && setError(plainError(e, 'This PDF couldn’t be read.')));
    return () => { alive = false; };
  }, [bytes]);

  const counts = useMemo(() => {
    if (!shapes) return null;
    const land = shapes.filter((s) => { const sw = s.rotation % 180 === 90; return (sw ? s.height : s.width) > (sw ? s.width : s.height); }).length;
    return { all: shapes.length, odd: Math.ceil(shapes.length / 2), even: Math.floor(shapes.length / 2), landscape: land, portrait: shapes.length - land };
  }, [shapes]);

  let rangePages: number[] | null = null;
  let rangeError: string | null = null;
  if (filter === 'range' && range.trim()) {
    try { rangePages = parsePageRange(range, ctx.pageCount); } catch (e) { rangeError = plainError(e); }
  }
  const selected = !counts ? 0 : filter === 'range' ? (rangePages?.length ?? 0) : counts[filter];

  const run = async () => {
    if (!bytes) return;
    setError(null);
    setPhase('working');
    setBusy(true);
    try {
      const { rotatePages } = await import('@casualoffice/pdf/tools/rotate');
      const r = await rotatePages(bytes, { delta, filter, range: rangePages ?? undefined });
      if (signal.aborted) return;
      setResult(r);
      setPhase('done');
    } catch (e) {
      if (signal.aborted) return;
      setError(plainError(e, 'The pages couldn’t be rotated.'));
      setPhase('idle');
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;

  if (phase === 'done' && result) {
    const dir = DIRECTIONS.find((d) => d.delta === delta)!;
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={result.bytes} fileName={`${ctx.baseName}-rotated.pdf`} onReset={() => { setPhase('idle'); setResult(null); }}>
          Rotated {fmtPages(result.rotated)} {dir.label.toLowerCase()}. Text, links and annotations are unchanged.
          <span className="pe-hint">The editor shows pages in their original orientation; the new rotation appears when the file is opened in any PDF reader.</span>
        </ResultBox>
      </div>
    );
  }

  const filters: { id: RotateFilter; label: string; n?: number }[] = [
    { id: 'all', label: 'All pages', n: counts?.all },
    { id: 'odd', label: 'Odd pages', n: counts?.odd },
    { id: 'even', label: 'Even pages', n: counts?.even },
    { id: 'landscape', label: 'Landscape only', n: counts?.landscape },
    { id: 'portrait', label: 'Portrait only', n: counts?.portrait },
    { id: 'range', label: 'Page range' },
  ];

  return (
    <div className="tool-panel">
      <fieldset className="pe-fieldset" disabled={phase === 'working'}>
        <legend className="pe-legend">Direction</legend>
        <div className="tool-options">
          {DIRECTIONS.map((d) => (
            <label key={d.delta} className="tool-option">
              <span className="pe-radio"><input type="radio" name="rotate-dir" checked={delta === d.delta} onChange={() => setDelta(d.delta)} /> <strong>{d.label}</strong></span>
              <span className="pe-muted">{d.hint}</span>
              {'recommended' in d && <span className="tool-option__badge">Most common</span>}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="pe-fieldset" disabled={phase === 'working'}>
        <legend className="pe-legend">Which pages</legend>
        <div className="pe-radios">
          {filters.map((f) => (
            <label key={f.id} className="pe-radio">
              <input type="radio" name="rotate-filter" checked={filter === f.id} onChange={() => setFilter(f.id)} />
              {f.label}{f.n != null && <span className="pe-muted"> ({f.n})</span>}
            </label>
          ))}
          <input
            className="pe-input pe-input--range"
            aria-label="Page range, for example 1-3, 5"
            placeholder="e.g. 1-3, 5"
            value={range}
            onChange={(e) => { setRange(e.target.value); setFilter('range'); }}
          />
        </div>
        {rangeError && <p className="pe-field-error" role="alert">{rangeError}</p>}
      </fieldset>
      <p className="pe-muted">Lossless: only the page orientation changes, adding to any rotation the page already has.</p>
      <SignatureNote count={signatures} />
      {error && <ErrorBox message={error} onRetry={run} />}
      {phase === 'working' && <Progress label="Rotating…" />}
      <div className="tool-actions">
        <button
          type="button"
          className="signdlg__btn signdlg__btn--primary"
          disabled={!bytes || !shapes || phase === 'working' || selected === 0 || !!rangeError}
          onClick={run}
        >
          {selected === 0 ? (filter === 'range' && !range.trim() ? 'Enter pages to rotate' : 'No matching pages') : `Rotate ${selected} page${selected === 1 ? '' : 's'}`}
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'rotate',
  title: 'Rotate pages',
  description: 'Turn all, odd, even or selected pages — lossless',
  icon: 'rotate',
  category: 'organize',
  Panel: RotatePanel,
  batch: {
    suffix: 'rotated',
    defaults: { angle: '90', filter: 'all' },
    fields: [
      { key: 'angle', label: 'Rotate', type: 'select', options: [{ value: '90', label: '90° clockwise' }, { value: '180', label: '180°' }, { value: '-90', label: '90° counter-clockwise' }] },
      { key: 'filter', label: 'Pages', type: 'select', options: [{ value: 'all', label: 'All pages' }, { value: 'odd', label: 'Odd pages' }, { value: 'even', label: 'Even pages' }, { value: 'landscape', label: 'Landscape pages' }, { value: 'portrait', label: 'Portrait pages' }] },
    ],
    summary: (o) => `${Number(o.angle) === 180 ? '180°' : Number(o.angle) < 0 ? '90° left' : '90° right'} · ${o.filter === 'all' ? 'all pages' : `${o.filter} pages`}`,
  },
};
