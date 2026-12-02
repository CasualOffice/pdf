// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { CropRequest, CropResult, FracRect, PageGeometry } from '@casualoffice/pdf/tools/crop';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, Progress, ResultBox, ScopePicker, SignatureNote, fmtPages, plainError, resolveScope, useDocumentBytes, type Scope } from './pageedit-ui';
import { countSignatures, loadPdf } from '@casualoffice/pdf/tools/pageedit-util';

const PT_PER_MM = 72 / 25.4;
const FULL: FracRect = { x: 0, y: 0, w: 1, h: 1 };
const PREVIEW_PX = 640; // render width; CSS scales it down
const TRIM_PX = 300; // auto-trim detection render width (low DPI is plenty)

type Margins = { top: number; right: number; bottom: number; left: number };
const SIDES: (keyof Margins)[] = ['top', 'bottom', 'left', 'right'];

const round1 = (n: number) => Math.round(n * 10) / 10;

function rectToMm(r: FracRect, g: PageGeometry): Margins {
  return {
    top: round1((r.y * g.height) / PT_PER_MM),
    bottom: round1(((1 - r.y - r.h) * g.height) / PT_PER_MM),
    left: round1((r.x * g.width) / PT_PER_MM),
    right: round1(((1 - r.x - r.w) * g.width) / PT_PER_MM),
  };
}

function mmToRect(m: Margins, g: PageGeometry): FracRect {
  const l = Math.max(0, (m.left * PT_PER_MM) / g.width), r = Math.max(0, (m.right * PT_PER_MM) / g.width);
  const t = Math.max(0, (m.top * PT_PER_MM) / g.height), b = Math.max(0, (m.bottom * PT_PER_MM) / g.height);
  return { x: Math.min(l, 1), y: Math.min(t, 1), w: Math.max(0, 1 - l - r), h: Math.max(0, 1 - t - b) };
}

function CropPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [geo, setGeo] = useState<PageGeometry[] | null>(null);
  const [signatures, setSignatures] = useState(0);
  const [rect, setRect] = useState<FracRect>(FULL);
  const [mode, setMode] = useState<'manual' | 'auto'>('manual');
  const [scope, setScope] = useState<Scope>('current');
  const [range, setRange] = useState('');
  const [phase, setPhase] = useState<'idle' | 'working' | 'done'>('idle');
  const [progress, setProgress] = useState<{ label: string; value?: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(CropResult & { reset: boolean; auto: boolean }) | null>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [trimNote, setTrimNote] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  const pageNo = Math.min(Math.max(1, ctx.currentPage), Math.max(1, ctx.pageCount));
  const g = geo?.[pageNo - 1];

  // Page geometry + signature check.
  useEffect(() => {
    if (!bytes) return;
    let alive = true;
    (async () => {
      const { readPageGeometry } = await import('@casualoffice/pdf/tools/crop');
      const [gg, sig] = await Promise.all([readPageGeometry(bytes), loadPdf(bytes).then(countSignatures)]);
      if (alive) { setGeo(gg); setSignatures(sig); }
    })().catch((e) => alive && setError(plainError(e, 'This PDF couldn’t be read.')));
    return () => { alive = false; };
  }, [bytes]);

  // Preview of the current page, as readers display it (/Rotate applied).
  useEffect(() => {
    if (!bytes || !g) return;
    let alive = true;
    (async () => {
      const { renderPageRgba } = await import('@casualoffice/pdf/tools/render');
      const img = await renderPageRgba(bytes, pageNo - 1, PREVIEW_PX, { visual: true, withAnnotations: true });
      const c = canvasRef.current;
      if (!alive || !c) return;
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d')!.putImageData(new ImageData(img.rgba, img.width, img.height), 0, 0);
      setPreviewReady(true);
    })().catch(() => alive && setError('The page preview couldn’t be drawn. You can still crop with the margin fields.'));
    return () => { alive = false; };
  }, [bytes, g, pageNo]);

  const toFrac = (e: RPointerEvent) => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const onDown = (e: RPointerEvent) => {
    if (phase === 'working') return;
    stageRef.current?.setPointerCapture?.(e.pointerId);
    dragRef.current = toFrac(e);
    setMode('manual');
    setTrimNote(null);
  };
  const onMove = (e: RPointerEvent) => {
    const s = dragRef.current;
    if (!s) return;
    const p = toFrac(e);
    setRect({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
  };
  const onUp = () => {
    dragRef.current = null;
    setRect((r) => (r.w < 0.02 || r.h < 0.02 ? FULL : r)); // a click (no drag) resets
  };

  const detect = async (page: number): Promise<FracRect | null> => {
    const [{ renderPageRgba }, { contentBounds }] = await Promise.all([import('@casualoffice/pdf/tools/render'), import('@casualoffice/pdf/tools/crop')]);
    const img = await renderPageRgba(bytes!, page - 1, TRIM_PX, { visual: true, withAnnotations: true });
    return contentBounds(img.rgba, img.width, img.height, { pad: 0.015 });
  };

  const autoTrim = async () => {
    if (!bytes) return;
    setError(null);
    try {
      const r = await detect(pageNo);
      if (!r) { setTrimNote('This page looks blank, so there’s nothing to trim to.'); return; }
      setRect(r);
      setMode('auto');
      setTrimNote(scope === 'current' ? null : 'Each page will be trimmed to its own content.');
    } catch (e) {
      setError(plainError(e, 'White margins couldn’t be detected on this page.'));
    }
  };

  const run = async (reset: boolean) => {
    if (!bytes || !g) return;
    let pages: number[];
    try { pages = resolveScope(scope, range, ctx); } catch (e) { setError(plainError(e)); return; }
    setError(null);
    setPhase('working');
    setBusy(true);
    try {
      const { cropPages } = await import('@casualoffice/pdf/tools/crop');
      let requests: CropRequest[];
      if (reset) {
        requests = pages.map((page) => ({ page, reset: true }));
      } else if (mode === 'auto' && pages.length > 1) {
        requests = [];
        for (let i = 0; i < pages.length; i++) {
          if (signal.aborted) return;
          setProgress({ label: `Finding margins on page ${pages[i]} of ${ctx.pageCount}…`, value: i / pages.length });
          const r = pages[i] === pageNo ? rect : await detect(pages[i]);
          if (r) requests.push({ page: pages[i], rect: r });
        }
      } else if (pages.length === 1 && pages[0] === pageNo) {
        requests = [{ page: pageNo, rect }];
      } else {
        // Same physical margins on every page (predictable across page sizes).
        const m = rectToMm(rect, g);
        const pts = { top: m.top * PT_PER_MM, right: m.right * PT_PER_MM, bottom: m.bottom * PT_PER_MM, left: m.left * PT_PER_MM };
        requests = pages.map((page) => ({ page, margins: pts }));
      }
      setProgress({ label: reset ? 'Removing crop…' : 'Cropping…' });
      const r = await cropPages(bytes, requests);
      if (signal.aborted) return;
      setResult({ ...r, reset, auto: mode === 'auto' });
      setPhase('done');
    } catch (e) {
      if (signal.aborted) return;
      setError(plainError(e, 'The pages couldn’t be cropped.'));
      setPhase('idle');
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;

  if (phase === 'done' && result) {
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={result.bytes} fileName={`${ctx.baseName}-cropped.pdf`} onReset={() => { setPhase('idle'); setResult(null); }}>
          {result.reset
            ? <>Removed the crop from {fmtPages(result.cropped)}. The full pages show again.</>
            : result.cropped.length
              ? <>Cropped {fmtPages(result.cropped)}. Nothing was deleted: content outside the crop is only hidden, and “Remove crop” brings it back.</>
              : <>No pages were cropped.</>}
          {result.skipped.length > 0 && <> Skipped {fmtPages(result.skipped)} — the crop would have left almost nothing.</>}
        </ResultBox>
      </div>
    );
  }

  const mm = g ? rectToMm(rect, g) : null;
  const setMm = (side: keyof Margins, v: string) => {
    if (!g || !mm) return;
    const n = Number(v.replace(',', '.'));
    if (!Number.isFinite(n)) return;
    setRect(mmToRect({ ...mm, [side]: Math.max(0, n) }, g));
    setMode('manual');
    setTrimNote(null);
  };
  const isFull = rect.x <= 0.0005 && rect.y <= 0.0005 && rect.w >= 0.999 && rect.h >= 0.999;
  let scopePages: number[] = [];
  try { scopePages = resolveScope(scope, range, ctx); } catch { /* shown on apply */ }
  const anyCropped = !!geo && scopePages.some((p) => geo[p - 1]?.cropped);
  const working = phase === 'working';

  return (
    <div className="tool-panel">
      <p className="pe-muted">
        Drag on the page to choose the area to keep. Page {pageNo} of {ctx.pageCount}.
        {g && g.rotation !== 0 && <> This page is rotated — the preview shows it the way PDF readers display it.</>}
      </p>
      <div className="pe-crop">
        <div
          ref={stageRef}
          className="pe-crop__stage"
          style={g ? { aspectRatio: `${g.width} / ${g.height}`, width: `min(100%, calc(20rem * ${g.width / g.height}))` } : undefined}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          data-testid="crop-stage"
          aria-label="Page preview — drag to choose the crop area. Use the margin fields to adjust it with the keyboard."
          role="img"
        >
          <canvas ref={canvasRef} className="pe-crop__canvas" aria-hidden="true" />
          {!previewReady && <span className="pe-crop__loading">Loading preview…</span>}
          {!isFull && (
            <div
              className="pe-crop__box"
              style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
            />
          )}
        </div>
        <div className="pe-crop__side">
          <fieldset className="pe-fieldset" disabled={working || !g}>
            <legend className="pe-legend">Margins to trim (mm)</legend>
            <div className="pe-grid2">
              {SIDES.map((s) => (
                <label key={s} className="pe-field">
                  <span className="pe-label">{s[0].toUpperCase() + s.slice(1)}</span>
                  <input
                    className="pe-input"
                    type="number"
                    min={0}
                    step={1}
                    inputMode="decimal"
                    value={mm ? mm[s] : 0}
                    onChange={(e) => setMm(s, e.target.value)}
                  />
                </label>
              ))}
            </div>
          </fieldset>
          <div className="pe-row">
            <button type="button" className="signdlg__btn" onClick={autoTrim} disabled={working || !g}>Auto-trim white margins</button>
            {!isFull && <button type="button" className="signdlg__btn" onClick={() => { setRect(FULL); setMode('manual'); setTrimNote(null); }} disabled={working}>Clear selection</button>}
          </div>
          {trimNote && <p className="pe-muted" role="status">{trimNote}</p>}
        </div>
      </div>
      <ScopePicker scope={scope} setScope={(s) => { setScope(s); if (mode === 'auto') setTrimNote(s === 'current' ? null : 'Each page will be trimmed to its own content.'); }} range={range} setRange={setRange} ctx={ctx} disabled={working} />
      {mode === 'manual' && scope !== 'current' && !isFull && <p className="pe-muted">The same margins are trimmed from each page.</p>}
      <p className="pe-muted">Cropping is non-destructive — it only hides the edges, so it can be undone with “Remove crop”. It is not a way to delete private content; use Redact for that.</p>
      <SignatureNote count={signatures} />
      {error && <ErrorBox message={error} />}
      {progress && <Progress label={progress.label} value={progress.value} />}
      <div className="tool-actions">
        {anyCropped && (
          <button type="button" className="signdlg__btn" onClick={() => run(true)} disabled={working}>Remove crop</button>
        )}
        <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => run(false)} disabled={working || !g || isFull}>
          {isFull ? 'Choose an area to crop' : 'Crop'}
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'crop',
  title: 'Crop pages',
  description: 'Trim margins or keep just an area — non-destructive',
  icon: 'crop',
  category: 'edit',
  Panel: CropPanel,
};
