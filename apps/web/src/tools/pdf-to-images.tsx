// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * PDF → Images: every page (or a range) as JPG/PNG rendered by the same PDFium
 * engine as the viewer, or the original embedded images extracted as-is.
 * One output → that file; several → `${base}-images.zip`. Pages are rendered and
 * encoded one at a time (bounded memory), with progress + Cancel.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ToolDef, ToolPanelProps } from './types';
import './image-tools.css';

type Mode = 'pages' | 'extract';
type Format = 'jpg' | 'png';
type Quality = 'normal' | 'high';
type Engine = typeof import('@casualoffice/pdf/tools/pdf-to-images');

const loadEngine = () => import('@casualoffice/pdf/tools/pdf-to-images');

interface Done { blob: Blob; fileName: string; count: number; clampedPages: number[]; skipped: number }

function Radio<T extends string>({ name, value, current, onChange, label, hint, badge, disabled }: { name: string; value: T; current: T; onChange: (v: T) => void; label: string; hint?: string; badge?: string; disabled?: boolean }) {
  return (
    <label className="tool-option">
      <input type="radio" name={name} value={value} checked={current === value} onChange={() => onChange(value)} disabled={disabled} />
      <span>
        {label} {badge && <span className="tool-option__badge">{badge}</span>}
        {hint && <span className="tool-option__hint">{hint}</span>}
      </span>
    </label>
  );
}

function PdfToImagesPanel({ ctx, signal }: ToolPanelProps) {
  const [mode, setMode] = useState<Mode>('pages');
  const [format, setFormat] = useState<Format>('jpg');
  const [quality, setQuality] = useState<Quality>('normal');
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState(() => (ctx.pageCount > 1 ? `${ctx.currentPage}` : '1'));
  const [engine, setEngine] = useState<Engine | null>(null);
  const [sizes, setSizes] = useState<{ width: number; height: number }[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<Done | null>(null);
  const bytesRef = useRef<Uint8Array | null>(null);
  const runRef = useRef<AbortController | null>(null);
  const resultBtn = useRef<HTMLButtonElement>(null);

  // Load the engine + measure pages once (cheap: no rendering) for the size estimate.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const eng = await loadEngine();
        if (!live) return;
        setEngine(eng);
        const bytes = await ctx.getBytes();
        bytesRef.current = bytes;
        const s = await eng.measurePages(bytes);
        if (live) setSizes(s);
      } catch {
        /* the estimate is optional; a real failure surfaces on Convert */
      }
    })();
    return () => { live = false; runRef.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pageCount = sizes?.length ?? ctx.pageCount;
  const parsed = useMemo(() => {
    if (!engine) return null;
    return engine.parsePageRange(scope === 'all' ? '' : range, pageCount);
  }, [engine, scope, range, pageCount]);
  const rangeError = parsed && 'error' in parsed ? parsed.error : null;
  const pages = parsed && 'pages' in parsed ? parsed.pages : null;

  const estimate = useMemo(() => {
    if (!engine || !sizes || !pages || mode !== 'pages') return null;
    const dpi = engine.QUALITY[quality].dpi;
    const px = pages.map((i) => { const r = engine.renderSize(sizes[i].width, sizes[i].height, dpi); return r.width * r.height; });
    return engine.estimateOutputBytes(px, format);
  }, [engine, sizes, pages, mode, quality, format]);
  const huge = engine && estimate !== null && estimate > engine.HUGE_OUTPUT_BYTES;

  const running = progress !== null;

  const run = async () => {
    if (!engine || !pages || running) return;
    setError(null);
    setNotice(null);
    setResult(null);
    const ac = new AbortController();
    runRef.current = ac;
    const onHubAbort = () => ac.abort();
    signal.addEventListener('abort', onHubAbort);
    setProgress({ done: 0, total: pages.length });
    try {
      const bytes = bytesRef.current ?? (await ctx.getBytes());
      bytesRef.current = bytes;
      const opts = { signal: ac.signal, onProgress: (p: { done: number; total: number }) => setProgress({ done: p.done, total: p.total }) };
      const out = mode === 'pages'
        ? await engine.renderPagesToImages(bytes, { pages, format, quality, baseName: ctx.baseName }, opts)
        : await engine.extractEmbeddedImages(bytes, { pages, baseName: ctx.baseName }, opts);
      if (ac.signal.aborted) throw Object.assign(new Error('Cancelled.'), { name: 'AbortError' });
      setResult(out);
      ctx.download(out.blob, out.fileName);
      setTimeout(() => resultBtn.current?.focus(), 0);
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') setNotice('Cancelled — nothing was saved.');
      else setError(friendly(e));
    } finally {
      signal.removeEventListener('abort', onHubAbort);
      runRef.current = null;
      setProgress(null);
    }
  };

  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const n = pages?.length ?? 0;
  const label = mode === 'extract' ? 'Extract images' : `Convert ${n} page${n === 1 ? '' : 's'} to ${format.toUpperCase()}`;

  return (
    <div className="tool-panel">
      <fieldset className="imgtool-group" disabled={running}>
        <legend>What to save</legend>
        <div className="imgtool-seg">
          <Radio name="p2i-mode" value="pages" current={mode} onChange={setMode} label="Pages as images" hint="Each page as one picture" badge="Recommended" />
          <Radio name="p2i-mode" value="extract" current={mode} onChange={setMode} label="Extract embedded images" hint="The original photos and graphics inside the file" />
        </div>
      </fieldset>

      {mode === 'pages' ? (
        <div className="imgtool-row">
          <fieldset className="imgtool-group" disabled={running}>
            <legend>Format</legend>
            <div className="imgtool-seg">
              <Radio name="p2i-format" value="jpg" current={format} onChange={setFormat} label="JPG" hint="Smaller files" badge="Recommended" />
              <Radio name="p2i-format" value="png" current={format} onChange={setFormat} label="PNG" hint="Lossless, sharper text" />
            </div>
          </fieldset>
          <fieldset className="imgtool-group" disabled={running}>
            <legend>Quality</legend>
            <div className="imgtool-seg">
              <Radio name="p2i-quality" value="normal" current={quality} onChange={setQuality} label="Normal" hint="150 DPI" badge="Recommended" />
              <Radio name="p2i-quality" value="high" current={quality} onChange={setQuality} label="High" hint="300 DPI, for print" />
            </div>
          </fieldset>
        </div>
      ) : (
        <p className="imgtool-note">JPEG images are saved exactly as they are stored in the PDF (no quality loss); other images are saved as PNG. Each image is saved once, even if it appears on several pages.</p>
      )}

      <fieldset className="imgtool-group" disabled={running}>
        <legend>Pages</legend>
        <div className="imgtool-seg">
          <Radio name="p2i-scope" value="all" current={scope} onChange={setScope} label={`All pages (${pageCount})`} />
          <label className="tool-option imgtool-range">
            <input type="radio" name="p2i-scope" value="range" aria-label="Selected pages" checked={scope === 'range'} onChange={() => setScope('range')} />
            <input
              type="text"
              inputMode="numeric"
              aria-label="Page range, for example 1-3, 5"
              placeholder="e.g. 1-3, 5"
              value={range}
              aria-invalid={scope === 'range' && !!rangeError}
              aria-describedby={scope === 'range' && rangeError ? 'p2i-range-err' : undefined}
              onFocus={() => setScope('range')}
              onChange={(e) => { setScope('range'); setRange(e.target.value); }}
              onKeyDown={(e) => { if (e.key === 'Enter') void run(); }}
            />
          </label>
        </div>
        {scope === 'range' && rangeError && <p id="p2i-range-err" className="imgtool-fielderr" role="alert">{rangeError}</p>}
      </fieldset>

      {estimate !== null && !running && !result && (
        huge
          ? <p className="imgtool-warn" role="status">About {engine!.formatBytes(estimate)} — that’s a very large download and may take a while. Consider Normal quality, JPG, or fewer pages.</p>
          : <p className="imgtool-note">Estimated size: about {engine!.formatBytes(estimate)}{n > 1 ? ` (${n} images in a ZIP)` : ''}.</p>
      )}

      {running && (
        <div className="tool-progress" role="status" aria-live="polite">
          <span>{mode === 'extract' ? 'Extracting' : 'Rendering'} page {Math.min(progress!.done + 1, progress!.total)} of {progress!.total}…</span>
          <div className="tool-progress__track" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ width: `${pct}%` }} /></div>
        </div>
      )}

      {error && <div className="tool-error" role="alert">{error}</div>}
      {notice && <p className="imgtool-note" role="status">{notice}</p>}
      {result && (
        <div className="tool-result" role="status">
          <strong>Saved {result.count} image{result.count === 1 ? '' : 's'}</strong> — {result.fileName} ({engine!.formatBytes(result.blob.size)}).
          {result.clampedPages.length > 0 && <> Page{result.clampedPages.length > 1 ? 's' : ''} {result.clampedPages.join(', ')} {result.clampedPages.length > 1 ? 'were' : 'was'} very large, so {result.clampedPages.length > 1 ? 'they were' : 'it was'} rendered at a lower resolution.</>}
          {result.skipped > 0 && <> {result.skipped} image{result.skipped === 1 ? ' was' : 's were'} in a format that can’t be extracted directly (use “Pages as images” to capture {result.skipped === 1 ? 'it' : 'them'}).</>}
        </div>
      )}

      <div className="tool-actions">
        {running ? (
          <button type="button" className="signdlg__btn" onClick={() => runRef.current?.abort()}>Cancel</button>
        ) : result ? (
          <>
            <button type="button" className="signdlg__btn" onClick={() => setResult(null)}>Convert again</button>
            <button ref={resultBtn} type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => ctx.download(result.blob, result.fileName)}>Download again</button>
          </>
        ) : (
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => void run()} disabled={!engine || !pages}>
            {engine ? label : 'Loading…'}
          </button>
        )}
      </div>
    </div>
  );
}

function friendly(e: unknown): string {
  const msg = e instanceof Error ? e.message : '';
  if (/memory|allocate|RangeError/i.test(msg) || e instanceof RangeError) return 'Your browser ran out of memory. Try Normal quality, JPG, or fewer pages at a time.';
  if (msg && !/^[A-Z_]+$|undefined|null|is not a function/.test(msg)) return msg;
  return 'Something went wrong while creating the images. Please try again.';
}

export const tool: ToolDef = {
  id: 'pdf-to-images',
  title: 'PDF to images',
  description: 'Save pages as JPG or PNG, or extract the images inside',
  icon: 'image',
  category: 'convert',
  Panel: PdfToImagesPanel,
  batch: {
    suffix: 'page',
    defaults: { format: 'jpg', quality: 'normal' },
    fields: [
      { key: 'format', label: 'Format', type: 'select', options: [{ value: 'jpg', label: 'JPG (smaller)' }, { value: 'png', label: 'PNG (lossless)' }] },
      { key: 'quality', label: 'Resolution', type: 'select', options: [{ value: 'normal', label: '150 DPI (screen)' }, { value: 'high', label: '300 DPI (print)' }] },
    ],
    summary: (o) => `${String(o.format).toUpperCase()} · ${o.quality === 'high' ? '300' : '150'} DPI`,
  },
};
