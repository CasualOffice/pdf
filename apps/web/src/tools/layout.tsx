// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useId, useState } from 'react';
import type { NupCount, NupOrder, ResizeMode } from '@casualoffice/pdf/tools/layout';
import { parsePageRange, loadPdf, countSignatures } from '@casualoffice/pdf/tools/pageedit-util';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, ResultBox, SignatureNote, StructureNotes, plainError, useDocumentBytes } from './pageedit-ui';
import { CancellableProgress, plural, useToolRun } from './run-ui';

/**
 * Page layout tools: N-up (several pages per sheet), Booklet (saddle-stitch
 * imposition) and Resize pages. Engines: `@casualoffice/pdf/tools/layout`.
 */

type Engine = typeof import('@casualoffice/pdf/tools/layout');
const loadEngine = () => import('@casualoffice/pdf/tools/layout');

const PAPERS: { id: string; label: string }[] = [
  { id: '', label: 'Same as the original pages' },
  { id: 'a4', label: 'A4' },
  { id: 'letter', label: 'Letter' },
  { id: 'a3', label: 'A3' },
  { id: 'legal', label: 'Legal' },
  { id: 'tabloid', label: 'Tabloid' },
];

function useSignatures(bytes: Uint8Array | null): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!bytes) return;
    let alive = true;
    loadPdf(bytes).then(countSignatures).then((c) => alive && setN(c), () => {});
    return () => { alive = false; };
  }, [bytes]);
  return n;
}

const ORDER_LABEL: Record<NupOrder, string> = {
  across: 'Across, then down (Z)',
  down: 'Down, then across (N)',
  'across-rtl': 'Across right-to-left',
  'down-rtl': 'Down, right-to-left columns',
};

/** Little diagram of the N-up grid with the placement order. */
function NupDiagram({ count, order, landscape }: { count: NupCount; order: NupOrder; landscape: boolean }) {
  const grid = { 2: [2, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3] }[count]!;
  const [cols, rows] = grid as [number, number];
  const nums: number[] = new Array(cols * rows);
  let k = 1;
  const rtl = order.endsWith('rtl');
  if (order.startsWith('across')) for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) nums[r * cols + (rtl ? cols - 1 - c : c)] = k++;
  else for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) nums[r * cols + (rtl ? cols - 1 - c : c)] = k++;
  return (
    <div className="lay-diagram" style={{ aspectRatio: landscape ? '1.414 / 1' : '1 / 1.414', gridTemplateColumns: `repeat(${cols}, 1fr)` }} aria-hidden="true">
      {nums.map((n, i) => <span key={i}>{n}</span>)}
    </div>
  );
}

function NupPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const uid = useId();
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const signatures = useSignatures(bytes);
  const [count, setCount] = useState<NupCount>(4);
  const [order, setOrder] = useState<NupOrder>('across');
  const [paper, setPaper] = useState('');
  const [marginMm, setMarginMm] = useState('6');
  const [gapMm, setGapMm] = useState('3');
  const [border, setBorder] = useState(false);
  const run = useToolRun<{ bytes: Uint8Array; sheets: number; pages: number; notes?: string[] }>(signal, setBusy, 'The pages couldn’t be arranged.');
  const mm = (s: string) => (/^\d+(\.\d+)?$/.test(s.trim()) ? Number(s) : null);
  const m = mm(marginMm), g = mm(gapMm);
  const fieldError = m == null || g == null ? 'Margins must be numbers (millimetres), 0 or more.' : m > 60 || g > 60 ? 'Margins can be at most 60 mm.' : null;
  const landscape = count === 2 || count === 6;

  const apply = () => {
    if (!bytes || fieldError) return;
    void run.start('Arranging pages…', async (sig, report) => {
      const e: Engine = await loadEngine();
      return e.nUp(bytes, {
        perSheet: count, order, paper: paper || undefined, margin: m! * e.MM, gap: g! * e.MM, border, signal: sig,
        onProgress: (d, t) => report({ label: `Sheet ${d} of ${t}`, value: d / t }),
      });
    });
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;
  if (run.phase === 'done' && run.result) {
    const r = run.result;
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={r.bytes} fileName={`${ctx.baseName}-${count}up.pdf`} onReset={run.reset}>
          <span data-testid="nup-result">Put {plural(r.pages, 'page')} on {plural(r.sheets, 'sheet')}, {count} per sheet.</span>
          <span className="pe-hint">Comments and filled form fields were drawn onto the pages. Text stays sharp and selectable.</span>
          <StructureNotes notes={r.notes} />
        </ResultBox>
      </div>
    );
  }
  const working = run.phase === 'working';
  const sheets = Math.ceil(ctx.pageCount / count);
  return (
    <div className="tool-panel">
      <div className="pe-crop">
        <NupDiagram count={count} order={order} landscape={landscape} />
        <div className="pe-crop__side">
          <fieldset className="pe-fieldset" disabled={working}>
            <legend className="pe-legend">Pages per sheet</legend>
            <div className="pe-radios">
              {([2, 4, 6, 9] as NupCount[]).map((n) => (
                <label key={n} className="pe-radio"><input type="radio" name={`${uid}-n`} checked={count === n} onChange={() => setCount(n)} /> {n}{n === 4 ? ' (recommended)' : ''}</label>
              ))}
            </div>
          </fieldset>
          <label className="pe-field">
            <span className="pe-label">Page order</span>
            <select className="pe-input" value={order} onChange={(e) => setOrder(e.target.value as NupOrder)} disabled={working}>
              {(Object.keys(ORDER_LABEL) as NupOrder[]).map((o) => <option key={o} value={o}>{ORDER_LABEL[o]}</option>)}
            </select>
          </label>
        </div>
      </div>
      <fieldset className="pe-fieldset" disabled={working}>
        <legend className="pe-legend">Sheet</legend>
        <div className="pe-grid2">
          <label className="pe-field"><span className="pe-label">Paper size</span>
            <select className="pe-input" value={paper} onChange={(e) => setPaper(e.target.value)}>{PAPERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
          </label>
          <label className="pe-field"><span className="pe-label">Outer margin (mm)</span><input className="pe-input" type="number" min={0} value={marginMm} onChange={(e) => setMarginMm(e.target.value)} /></label>
          <label className="pe-field"><span className="pe-label">Gap between pages (mm)</span><input className="pe-input" type="number" min={0} value={gapMm} onChange={(e) => setGapMm(e.target.value)} /></label>
        </div>
        <label className="pe-check"><input type="checkbox" checked={border} onChange={(e) => setBorder(e.target.checked)} /> Draw a thin border around each page</label>
      </fieldset>
      {fieldError && <p className="pe-field-error" role="alert">{fieldError}</p>}
      <SignatureNote count={signatures} />
      {run.error && <ErrorBox message={run.error} onRetry={apply} />}
      {run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={() => ctx.close()} disabled={working}>Close</button>
        <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!bytes || !!fieldError || working} onClick={apply}>
          Make {plural(sheets, 'sheet')}
        </button>
      </div>
    </div>
  );
}

function BookletPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const uid = useId();
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const signatures = useSignatures(bytes);
  const [rtl, setRtl] = useState(false);
  const [paper, setPaper] = useState('');
  const run = useToolRun<{ bytes: Uint8Array; sides: number; blanks: number; notes?: string[] }>(signal, setBusy, 'The booklet couldn’t be made.');
  const apply = () => {
    if (!bytes) return;
    void run.start('Making booklet…', async (sig, report) => {
      const e = await loadEngine();
      return e.booklet(bytes, { rtl, paper: paper || undefined, signal: sig, onProgress: (d, t) => report({ label: `Side ${d} of ${t}`, value: d / t }) });
    });
  };
  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;
  if (run.phase === 'done' && run.result) {
    const r = run.result;
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={r.bytes} fileName={`${ctx.baseName}-booklet.pdf`} onReset={run.reset}>
          <span data-testid="booklet-result">Booklet ready: {plural(r.sides / 2, 'sheet')} of paper ({plural(r.sides, 'printed side')}){r.blanks ? `, with ${plural(r.blanks, 'blank page')} added at the end` : ''}.</span>
          <span className="pe-hint">Print double-sided, flipping on the SHORT edge. Fold the stack in half and staple along the fold.</span>
          <StructureNotes notes={r.notes} />
        </ResultBox>
      </div>
    );
  }
  const working = run.phase === 'working';
  const sheets = Math.ceil(Math.max(1, ctx.pageCount) / 4);
  return (
    <div className="tool-panel">
      <p className="pe-muted">Rearranges the pages two to a side so that, printed double-sided and folded, they read in order — a saddle-stitched booklet. Blank pages are added to make a multiple of 4.</p>
      <fieldset className="pe-fieldset" disabled={working}>
        <legend className="pe-legend">Binding</legend>
        <div className="pe-radios">
          <label className="pe-radio"><input type="radio" name={`${uid}-b`} checked={!rtl} onChange={() => setRtl(false)} /> Left edge (most languages)</label>
          <label className="pe-radio"><input type="radio" name={`${uid}-b`} checked={rtl} onChange={() => setRtl(true)} /> Right edge (Arabic, Hebrew, manga)</label>
        </div>
      </fieldset>
      <label className="pe-field"><span className="pe-label">Printed sheet size</span>
        <select className="pe-input" value={paper} onChange={(e) => setPaper(e.target.value)} disabled={working}>
          <option value="">Two original pages side by side</option>
          {PAPERS.filter((p) => p.id).map((p) => <option key={p.id} value={p.id}>{p.label} (landscape)</option>)}
        </select>
      </label>
      <SignatureNote count={signatures} />
      {run.error && <ErrorBox message={run.error} onRetry={apply} />}
      {run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={() => ctx.close()} disabled={working}>Close</button>
        <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!bytes || working} onClick={apply}>
          Make booklet ({plural(sheets, 'sheet')})
        </button>
      </div>
    </div>
  );
}

const RESIZE_MODES: { id: ResizeMode; title: string; desc: string }[] = [
  { id: 'fit', title: 'Fit', desc: 'Scale to fit — nothing is cut off; may leave white edges' },
  { id: 'fill', title: 'Fill', desc: 'Scale to cover the page — edges may be cut off' },
  { id: 'stretch', title: 'Stretch', desc: 'Fill exactly — content may look squashed' },
];

function ResizePanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const uid = useId();
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const signatures = useSignatures(bytes);
  const [size, setSize] = useState('a4');
  const [cw, setCw] = useState('210');
  const [ch, setCh] = useState('297');
  const [unit, setUnit] = useState<'mm' | 'in'>('mm');
  const [mode, setMode] = useState<ResizeMode>('fit');
  const [keep, setKeep] = useState(true);
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState('');
  const [engine, setEngine] = useState<Engine | null>(null);
  const run = useToolRun<{ bytes: Uint8Array; resized: number }>(signal, setBusy, 'The pages couldn’t be resized.');
  useEffect(() => { loadEngine().then(setEngine, () => run.setError('The resize tool couldn’t load. Check your connection and try again.')); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  let fieldError: string | null = null;
  let target: { width: number; height: number } | null = null;
  let pages: number[] | undefined;
  if (engine) {
    if (size === 'custom') {
      const k = unit === 'mm' ? engine.MM : 72;
      const w = Number(cw), h = Number(ch);
      if (!(w > 0 && h > 0)) fieldError = 'Enter a width and height greater than 0.';
      else target = { width: w * k, height: h * k };
    } else target = { width: engine.PAPER[size]!.width, height: engine.PAPER[size]!.height };
  }
  if (scope === 'range') { try { pages = parsePageRange(range, ctx.pageCount); } catch (e) { fieldError ??= plainError(e); } }

  const apply = () => {
    if (!bytes || !engine || !target || fieldError) return;
    const t = target;
    void run.start('Resizing pages…', (sig) => engine.resizePages(bytes, { ...t, mode, keepOrientation: keep, pages, signal: sig }));
  };
  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;
  if (run.phase === 'done' && run.result) {
    const label = size === 'custom' ? `${cw} × ${ch} ${unit}` : engine?.PAPER[size]?.label;
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={run.result.bytes} fileName={`${ctx.baseName}-${size}.pdf`} onReset={run.reset}>
          <span data-testid="resize-result">Resized {plural(run.result.resized, 'page')} to {label} ({RESIZE_MODES.find((x) => x.id === mode)!.title.toLowerCase()}).</span>
          <span className="pe-hint">Text, links and comments move with the content.</span>
        </ResultBox>
      </div>
    );
  }
  const working = run.phase === 'working';
  return (
    <div className="tool-panel">
      <fieldset className="pe-fieldset" disabled={working}>
        <legend className="pe-legend">New page size</legend>
        <div className="pe-grid2">
          <label className="pe-field"><span className="pe-label">Size</span>
            <select className="pe-input" value={size} onChange={(e) => setSize(e.target.value)}>
              {PAPERS.filter((p) => p.id).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              <option value="custom">Custom…</option>
            </select>
          </label>
          {size === 'custom' && (
            <>
              <label className="pe-field"><span className="pe-label">Width ({unit})</span><input className="pe-input" type="number" min={0} value={cw} onChange={(e) => setCw(e.target.value)} /></label>
              <label className="pe-field"><span className="pe-label">Height ({unit})</span><input className="pe-input" type="number" min={0} value={ch} onChange={(e) => setCh(e.target.value)} /></label>
              <label className="pe-field"><span className="pe-label">Unit</span>
                <select className="pe-input" value={unit} onChange={(e) => setUnit(e.target.value as 'mm' | 'in')}><option value="mm">Millimetres</option><option value="in">Inches</option></select>
              </label>
            </>
          )}
        </div>
        <label className="pe-check"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep each page’s orientation (landscape pages stay landscape)</label>
      </fieldset>
      <fieldset className="pe-fieldset" disabled={working}>
        <legend className="pe-legend">How content fits</legend>
        <div className="tool-options">
          {RESIZE_MODES.map((m) => (
            <label key={m.id} className="tool-option">
              <span className="pe-radio"><input type="radio" name={`${uid}-m`} checked={mode === m.id} onChange={() => setMode(m.id)} /> <strong>{m.title}</strong></span>
              <span className="pe-muted">{m.desc}</span>
              {m.id === 'fit' && <span className="tool-option__badge">Recommended</span>}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="pe-fieldset" disabled={working}>
        <legend className="pe-legend">Which pages</legend>
        <div className="pe-radios">
          <label className="pe-radio"><input type="radio" name={`${uid}-s`} checked={scope === 'all'} onChange={() => setScope('all')} /> All pages ({ctx.pageCount})</label>
          <label className="pe-radio"><input type="radio" name={`${uid}-s`} checked={scope === 'range'} onChange={() => setScope('range')} /> Pages</label>
          <input className="pe-input pe-input--range" aria-label="Pages to resize, for example 1-3, 5" placeholder="e.g. 1-3, 5" value={range} onChange={(e) => { setRange(e.target.value); setScope('range'); }} />
        </div>
      </fieldset>
      {fieldError && <p className="pe-field-error" role="alert">{fieldError}</p>}
      <SignatureNote count={signatures} />
      {run.error && <ErrorBox message={run.error} onRetry={apply} />}
      {run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={() => ctx.close()} disabled={working}>Close</button>
        <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!bytes || !target || !!fieldError || working} onClick={apply}>
          Resize {scope === 'all' ? plural(ctx.pageCount, 'page') : pages ? plural(pages.length, 'page') : 'pages'}
        </button>
      </div>
    </div>
  );
}

export const nupTool: ToolDef = {
  id: 'n-up',
  title: 'Pages per sheet (N-up)',
  description: 'Put 2, 4, 6 or 9 pages on each sheet to save paper',
  icon: 'thumbnails',
  category: 'organize',
  Panel: NupPanel,
};

export const bookletTool: ToolDef = {
  id: 'booklet',
  title: 'Make a booklet',
  description: 'Arrange pages to print, fold and staple as a booklet',
  icon: 'spread',
  category: 'organize',
  Panel: BookletPanel,
};

export const resizeTool: ToolDef = {
  id: 'resize',
  title: 'Resize pages',
  description: 'Change page size to A4, Letter, A3 or custom — fit, fill or stretch',
  icon: 'fit-page',
  category: 'organize',
  Panel: ResizePanel,
};
