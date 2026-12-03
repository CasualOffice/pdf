// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { NumberPosition } from '@casualoffice/pdf/page-furniture';
import { TOOL_FONTS, fontOption } from '@casualoffice/pdf/tools/bundled-fonts';
import { parsePageRange, loadPdf, countSignatures } from '@casualoffice/pdf/tools/pageedit-util';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, ResultBox, SignatureNote, plainError, useDocumentBytes } from './pageedit-ui';
import { CancellableProgress, plural, useToolRun } from './run-ui';

/**
 * Page numbers — iLovePDF options: 3×3 position, margin, single/facing pages,
 * first number, skip first N, page range, text format, font, size, colour.
 * The preview draws the planned label on a real thumbnail of the first
 * numbered page, using the SAME planner as the engine (`planPageNumbers`).
 */

const POSITIONS: { id: NumberPosition; label: string }[] = [
  { id: 'top-left', label: 'Top left' }, { id: 'top-center', label: 'Top centre' }, { id: 'top-right', label: 'Top right' },
  { id: 'middle-left', label: 'Middle left' }, { id: 'middle-center', label: 'Middle centre' }, { id: 'middle-right', label: 'Middle right' },
  { id: 'bottom-left', label: 'Bottom left' }, { id: 'bottom-center', label: 'Bottom centre' }, { id: 'bottom-right', label: 'Bottom right' },
];
const MARGINS = [
  { id: 'small', label: 'Small', pt: 14 },
  { id: 'recommended', label: 'Recommended', pt: 28 },
  { id: 'big', label: 'Big', pt: 48 },
] as const;
const FORMATS = ['{n}', 'Page {n}', 'Page {n} of {p}', '{n} / {p}', '- {n} -'];
const PREVIEW_W = 220;

type Furniture = typeof import('@casualoffice/pdf/page-furniture');

function PageNumbersPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const uid = useId();
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [sizes, setSizes] = useState<{ vw: number; vh: number }[] | null>(null);
  const [signatures, setSignatures] = useState(0);
  const [engine, setEngine] = useState<Furniture | null>(null);
  const [position, setPosition] = useState<NumberPosition>('bottom-center');
  const [margin, setMargin] = useState<(typeof MARGINS)[number]['id']>('recommended');
  const [facing, setFacing] = useState(false);
  const [first, setFirst] = useState('1');
  const [skip, setSkip] = useState('0');
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState('');
  const [formatPreset, setFormatPreset] = useState('{n}');
  const [custom, setCustom] = useState('Page {n}');
  const [font, setFont] = useState('helvetica');
  const [size, setSize] = useState('11');
  const [color, setColor] = useState('#000000');
  const run = useToolRun<{ bytes: Uint8Array; numbered: number; missing: string[] }>(signal, setBusy, 'Page numbers couldn’t be added.');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [thumbPage, setThumbPage] = useState<number | null>(null);

  useEffect(() => {
    import('@casualoffice/pdf/page-furniture').then(setEngine, () => run.setError('The page-numbers tool couldn’t load. Check your connection and try again.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!bytes) return;
    let alive = true;
    (async () => {
      const doc = await loadPdf(bytes);
      const s = doc.getPages().map((p) => {
        const c = p.getCropBox();
        const swap = (((p.getRotation().angle % 360) + 360) % 360) % 180 === 90;
        return { vw: swap ? c.height : c.width, vh: swap ? c.width : c.height };
      });
      const sig = await countSignatures(doc);
      if (alive) { setSizes(s); setSignatures(sig); }
    })().catch((e) => alive && run.setError(plainError(e, 'This PDF couldn’t be read.')));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes]);

  const format = formatPreset === 'custom' ? custom : formatPreset;
  const num = (s: string, min: number) => (/^-?\d+$/.test(s.trim()) && Number(s) >= min ? Number(s) : null);
  const firstN = num(first, 0);
  const skipN = num(skip, 0);
  const sizeN = num(size, 4);
  let rangePages: number[] | undefined;
  let fieldError: string | null = null;
  if (scope === 'range') {
    try { rangePages = parsePageRange(range, ctx.pageCount); } catch (e) { fieldError = plainError(e); }
  }
  if (firstN == null) fieldError ??= 'The first number must be 0 or more.';
  if (skipN == null) fieldError ??= 'Pages to skip must be 0 or more.';
  if (sizeN == null || sizeN > 144) fieldError ??= 'Font size must be between 4 and 144.';
  if (!format.trim()) fieldError ??= 'Enter the text to print, for example “Page {n}”.';

  const opts = useMemo(() => ({
    position, margin: MARGINS.find((m) => m.id === margin)!.pt, facing, firstNumber: firstN ?? 1, skipFirst: skipN ?? 0,
    pages: rangePages, format, fontSize: sizeN ?? 11, color,
  }), [position, margin, facing, firstN, skipN, rangePages?.join(','), format, sizeN, color]); // eslint-disable-line react-hooks/exhaustive-deps

  // Approximate measuring for the preview: canvas text metrics in the chosen family.
  const fontDef = TOOL_FONTS.find((f) => f.id === font)!;
  const measure = useMemo(() => {
    const c = document.createElement('canvas').getContext('2d');
    return (t: string, s: number) => { if (!c) return t.length * s * 0.5; c.font = `${fontDef.id.endsWith('bold') ? 'bold ' : ''}${s}px ${fontDef.css}`; return c.measureText(t).width; };
  }, [fontDef]);
  const plan = useMemo(() => (engine && sizes && !fieldError ? engine.planPageNumbers(sizes, opts, measure) : []), [engine, sizes, opts, measure, fieldError]);
  const sample = plan[0];

  // Thumbnail of the first numbered page (re-rendered only when that page changes).
  useEffect(() => {
    if (!bytes || !sample || thumbPage === sample.pageIndex) return;
    let alive = true;
    const pageIndex = sample.pageIndex;
    (async () => {
      const { renderPageRgba } = await import('@casualoffice/pdf/tools/render');
      const img = await renderPageRgba(bytes, pageIndex, PREVIEW_W * 2, { visual: true, withAnnotations: true });
      const c = canvasRef.current;
      if (!alive || !c) return;
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d')!.putImageData(new ImageData(img.rgba, img.width, img.height), 0, 0);
      setThumbPage(pageIndex);
    })().catch(() => { /* preview is optional */ });
    return () => { alive = false; };
  }, [bytes, sample?.pageIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = () => {
    if (!bytes || !engine || fieldError) return;
    void run.start('Adding page numbers…', async (sig) => {
      const f = await fontOption(font);
      if (sig.aborted) throw Object.assign(new Error(), { name: 'AbortError' });
      return engine.addPageNumbers(bytes, { ...opts, ...f });
    });
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;

  if (run.phase === 'done' && run.result) {
    const r = run.result;
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={r.bytes} fileName={`${ctx.baseName}-numbered.pdf`} onReset={run.reset}>
          <span data-testid="pagenum-result">Numbered {plural(r.numbered, 'page')}{sample ? `, from “${sample.text}”` : ''}.</span>
          {r.missing.length > 0 && <span className="pe-hint">These characters have no font and were left out: {r.missing.join(' ')}</span>}
        </ResultBox>
      </div>
    );
  }

  const working = run.phase === 'working';
  const sw = sizes && sample ? sizes[sample.pageIndex]! : null;
  const k = sw ? PREVIEW_W / sw.vw : 1;
  return (
    <div className="tool-panel">
      <div className="pe-crop">
        <div className="pn-preview" style={{ width: PREVIEW_W, aspectRatio: sw ? `${sw.vw} / ${sw.vh}` : '3 / 4' }} aria-hidden="true">
          <canvas ref={canvasRef} className="pe-crop__canvas" />
          {sample && sw && (
            <span
              className="pn-preview__label"
              data-testid="pagenum-preview"
              style={{ left: sample.u * k, bottom: sample.v * k, fontSize: (sizeN ?? 11) * k, color, fontFamily: fontDef.css, fontWeight: fontDef.id.endsWith('bold') ? 700 : 400 }}
            >{sample.text}</span>
          )}
        </div>
        <div className="pe-crop__side">
          <fieldset className="pe-fieldset" disabled={working}>
            <legend className="pe-legend">Position</legend>
            <div className="pn-grid" role="radiogroup" aria-label="Position on the page">
              {POSITIONS.map((p) => (
                <label key={p.id} className="pn-grid__cell" title={p.label}>
                  <input type="radio" name={`${uid}-pos`} aria-label={p.label} checked={position === p.id} onChange={() => setPosition(p.id)} />
                  <span aria-hidden="true" />
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="pe-fieldset" disabled={working}>
            <legend className="pe-legend">Pages</legend>
            <div className="pe-radios">
              <label className="pe-radio"><input type="radio" name={`${uid}-mode`} checked={!facing} onChange={() => setFacing(false)} /> Single page</label>
              <label className="pe-radio" title="Left/right positions swap on even pages, like a printed book"><input type="radio" name={`${uid}-mode`} checked={facing} onChange={() => setFacing(true)} /> Facing pages</label>
            </div>
            <div className="pe-radios">
              <label className="pe-radio"><input type="radio" name={`${uid}-scope`} checked={scope === 'all'} onChange={() => setScope('all')} /> All pages</label>
              <label className="pe-radio"><input type="radio" name={`${uid}-scope`} checked={scope === 'range'} onChange={() => setScope('range')} /> Pages</label>
              <input className="pe-input pe-input--range" aria-label="Pages to number, for example 2-10" placeholder="e.g. 2-10" value={range} onChange={(e) => { setRange(e.target.value); setScope('range'); }} />
            </div>
            <div className="pe-grid2">
              <label className="pe-field"><span className="pe-label">Skip first pages</span><input className="pe-input" type="number" min={0} value={skip} onChange={(e) => setSkip(e.target.value)} data-testid="pagenum-skip" /></label>
              <label className="pe-field"><span className="pe-label">First number</span><input className="pe-input" type="number" min={0} value={first} onChange={(e) => setFirst(e.target.value)} /></label>
            </div>
          </fieldset>
        </div>
      </div>
      <fieldset className="pe-fieldset" disabled={working}>
        <legend className="pe-legend">Text</legend>
        <div className="pe-grid2">
          <label className="pe-field">
            <span className="pe-label">Format</span>
            <select className="pe-input" value={formatPreset} onChange={(e) => setFormatPreset(e.target.value)} data-testid="pagenum-format">
              {FORMATS.map((f) => <option key={f} value={f}>{f.replace('{n}', String(firstN ?? 1)).replace('{p}', String((firstN ?? 1) + Math.max(1, plan.length) - 1))}</option>)}
              <option value="custom">Custom…</option>
            </select>
          </label>
          {formatPreset === 'custom' && (
            <label className="pe-field"><span className="pe-label">Custom text ({'{n}'} = number, {'{p}'} = last)</span><input className="pe-input" value={custom} onChange={(e) => setCustom(e.target.value)} /></label>
          )}
          <label className="pe-field">
            <span className="pe-label">Font</span>
            <select className="pe-input" value={font} onChange={(e) => setFont(e.target.value)}>
              {TOOL_FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
          <label className="pe-field"><span className="pe-label">Size (pt)</span><input className="pe-input" type="number" min={4} max={144} value={size} onChange={(e) => setSize(e.target.value)} /></label>
          <label className="pe-field"><span className="pe-label">Colour</span><input className="pe-input" type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
          <label className="pe-field">
            <span className="pe-label">Margin</span>
            <select className="pe-input" value={margin} onChange={(e) => setMargin(e.target.value as typeof margin)}>
              {MARGINS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
        </div>
      </fieldset>
      {fieldError && <p className="pe-field-error" role="alert">{fieldError}</p>}
      <SignatureNote count={signatures} />
      {run.error && <ErrorBox message={run.error} onRetry={apply} />}
      {run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={() => ctx.close()} disabled={working}>Close</button>
        <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!bytes || !engine || !sizes || !!fieldError || !plan.length || working} onClick={apply}>
          {plan.length ? `Number ${plural(plan.length, 'page')}` : 'No pages to number'}
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'page-numbers',
  title: 'Page numbers',
  description: 'Number pages — position, format, font, skip a cover, facing pages',
  icon: 'file',
  category: 'edit',
  Panel: PageNumbersPanel,
  batch: {
    suffix: 'numbered',
    defaults: { position: 'bottom-center', format: '{n}', firstNumber: 1, skipFirst: 0, fontSize: 11 },
    fields: [
      { key: 'position', label: 'Position', type: 'select', options: ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'].map((v) => ({ value: v, label: v.replace('-', ' ').replace(/^./, (c) => c.toUpperCase()) })) },
      { key: 'format', label: 'Format', type: 'select', options: [{ value: '{n}', label: '1, 2, 3' }, { value: 'Page {n}', label: 'Page 1' }, { value: 'Page {n} of {p}', label: 'Page 1 of 9' }, { value: '{n} / {p}', label: '1 / 9' }] },
      { key: 'firstNumber', label: 'First number', type: 'number', min: 0, max: 99999 },
      { key: 'skipFirst', label: 'Skip first pages', type: 'number', min: 0, max: 50, help: 'Leave a cover unnumbered.' },
      { key: 'fontSize', label: 'Text size (pt)', type: 'number', min: 6, max: 48 },
    ],
    summary: (o) => `${String(o.format ?? '{n}').replace('{n}', '1').replace('{p}', '9')} · ${String(o.position ?? 'bottom-center').replace('-', ' ')}`,
  },
};
