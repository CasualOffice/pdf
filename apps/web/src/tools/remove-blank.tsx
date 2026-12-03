// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PageScan } from '@casualoffice/pdf/tools/pages-mix';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, ResultBox, StructureNotes, fmtPages, useDocumentBytes } from './pageedit-ui';

// Scanning only reads — the hub may close (and abort it) at any time.
const noBusy = () => {};
import { CancellableProgress, plural, useToolRun } from './run-ui';

/**
 * Remove blank pages — scan every page at low resolution (PDFium), score its
 * "ink", and preview the pages that would go. Sensitivity slider, per-page
 * keep toggles, and "keep pages with comments" so a page that only carries a
 * sticky note isn't lost.
 */

type Engine = typeof import('@casualoffice/pdf/tools/pages-mix');

/** Slider steps → ink-share threshold (0 … 2 %). Default index = 2 (0.1 %). */
const STEPS = [0, 0.0003, 0.001, 0.003, 0.006, 0.012, 0.02];
const STEP_LABEL = ['Only completely empty', 'Very strict', 'Recommended', 'Lenient', 'More lenient', 'Includes near-empty', 'Aggressive'];

function Thumb({ img, label, removed, onToggle }: { img: PageScan['thumbs'][number]; label: string; removed: boolean; onToggle: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.width, img.height), 0, 0);
  }, [img]);
  return (
    <label className={`blank-thumb${removed ? ' blank-thumb--removed' : ''}`}>
      <canvas ref={ref} aria-hidden="true" />
      <span className="pe-check"><input type="checkbox" checked={removed} onChange={onToggle} /> {label}</span>
    </label>
  );
}

function RemoveBlankPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [scan, setScan] = useState<PageScan | null>(null);
  const [step, setStep] = useState(2);
  const [keepAnnotated, setKeepAnnotated] = useState(true);
  const [overrides, setOverrides] = useState<Map<number, boolean>>(new Map());
  const scanRun = useToolRun<PageScan>(signal, noBusy, 'The pages couldn’t be checked.');
  const run = useToolRun<{ bytes: Uint8Array; removed: number; pageCount: number; pages: number[]; notes?: string[] }>(signal, setBusy, 'The pages couldn’t be removed.');

  const startScan = () => {
    if (!bytes) return;
    void scanRun.start('Checking pages…', async (sig, report) => {
      const e: Engine = await import('@casualoffice/pdf/tools/pages-mix');
      return e.scanPages(bytes, { signal: sig, onProgress: (d, t) => report({ label: `Checking page ${d} of ${t}`, value: d / t }) });
    });
  };
  useEffect(() => { if (bytes) startScan(); }, [bytes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (scanRun.result) setScan(scanRun.result); }, [scanRun.result]);

  const detected = useMemo(() => {
    if (!scan) return [] as number[];
    const keep = new Set(keepAnnotated ? scan.annotated : []);
    return scan.scores.map((_, i) => i + 1).filter((p) => scan.scores[p - 1]! <= STEPS[step]! && !keep.has(p));
  }, [scan, step, keepAnnotated]);
  const toRemove = useMemo(() => {
    const set = new Set(detected);
    for (const [p, on] of overrides) { if (on) set.add(p); else set.delete(p); }
    return [...set].sort((a, b) => a - b);
  }, [detected, overrides]);
  // Pages shown: detected + anything the user toggled.
  const shown = useMemo(() => [...new Set([...detected, ...overrides.keys()])].sort((a, b) => a - b), [detected, overrides]);

  const apply = () => {
    if (!bytes || !toRemove.length) return;
    const pages = toRemove;
    void run.start('Removing pages…', async () => {
      const e: Engine = await import('@casualoffice/pdf/tools/pages-mix');
      return { ...(await e.removePages(bytes, pages)), pages };
    });
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;
  if (run.phase === 'done' && run.result) {
    const r = run.result;
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={r.bytes} fileName={`${ctx.baseName}-no-blanks.pdf`} onReset={run.reset}>
          <span data-testid="blank-result">Removed {plural(r.removed, 'blank page')} ({fmtPages(r.pages)}). {plural(r.pageCount, 'page')} left.</span>
          <StructureNotes notes={r.notes} />
        </ResultBox>
      </div>
    );
  }
  const working = run.phase === 'working' || scanRun.phase === 'working';
  const allGone = scan && toRemove.length >= scan.scores.length;
  return (
    <div className="tool-panel">
      {scanRun.progress && <CancellableProgress progress={scanRun.progress} onCancel={scanRun.cancel} />}
      {scanRun.error && <ErrorBox message={scanRun.error} onRetry={startScan} />}
      {!scan && scanRun.phase === 'idle' && !scanRun.error && <button type="button" className="signdlg__btn" onClick={startScan}>Check pages</button>}
      {scan && (
        <>
          <fieldset className="pe-fieldset" disabled={working}>
            <legend className="pe-legend">What counts as blank</legend>
            <label className="pe-field">
              <span className="pe-label">Sensitivity: <strong>{STEP_LABEL[step]}</strong></span>
              <input type="range" min={0} max={STEPS.length - 1} step={1} value={step} onChange={(e) => { setStep(Number(e.target.value)); setOverrides(new Map()); }} aria-valuetext={STEP_LABEL[step]} data-testid="blank-sensitivity" />
            </label>
            <label className="pe-check"><input type="checkbox" checked={keepAnnotated} onChange={(e) => setKeepAnnotated(e.target.checked)} /> Keep pages that have comments or annotations</label>
          </fieldset>
          <div aria-live="polite" data-testid="blank-found" data-scores={scan.scores.map((s) => s.toFixed(5)).join(",")}>
            {shown.length === 0
              ? <p className="tool-result">No blank pages found{step < STEPS.length - 1 ? ' — move the slider right to include nearly-empty pages' : ''}.</p>
              : <p className="pe-muted">{plural(toRemove.length, 'page')} will be removed. Untick any you want to keep.</p>}
          </div>
          {shown.length > 0 && (
            <div className="blank-grid">
              {shown.map((p) => (
                <Thumb
                  key={p}
                  img={scan.thumbs[p - 1]!}
                  label={`Page ${p}`}
                  removed={toRemove.includes(p)}
                  onToggle={() => setOverrides((m) => new Map(m).set(p, !toRemove.includes(p)))}
                />
              ))}
            </div>
          )}
          {allGone && <p className="pe-warn" role="alert">Every page looks blank at this sensitivity — at least one page has to stay. Move the slider left.</p>}
        </>
      )}
      {run.error && <ErrorBox message={run.error} onRetry={apply} />}
      {run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={() => ctx.close()} disabled={run.phase === 'working'}>Close</button>
        <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!scan || !toRemove.length || !!allGone || working} onClick={apply}>
          {toRemove.length ? `Remove ${plural(toRemove.length, 'page')}` : 'Nothing to remove'}
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'remove-blank',
  title: 'Remove blank pages',
  description: 'Find empty pages (e.g. scan backs) and delete them — with preview',
  icon: 'trash',
  category: 'organize',
  Panel: RemoveBlankPanel,
};
