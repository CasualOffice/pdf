// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { Fragment, useEffect, useId, useRef, useState } from 'react';
import type { PdfComparison, TextChange, PixelComparison } from '@casualoffice/pdf/tools/compare';
import { PasswordField } from './protect';
import { toolSession } from './session';
import type { ToolDef, ToolPanelProps } from './types';

type Phase =
  | { k: 'pick' }
  | { k: 'reading'; done: number; total: number }
  | { k: 'password'; which: 'original' | 'revised'; wrong: boolean }
  | { k: 'result'; cmp: PdfComparison };

const KIND_LABEL: Record<TextChange['kind'], string> = { added: 'Added', removed: 'Removed', changed: 'Changed' };
const clip = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function ComparePanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const uid = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [openIsOriginal, setOpenIsOriginal] = useState(true);
  const [phase, setPhase] = useState<Phase>({ k: 'pick' });
  const [error, setError] = useState('');
  const [pw, setPw] = useState({ original: toolSession.openPassword, revised: '' });
  const [pwInput, setPwInput] = useState('');
  const runRef = useRef<AbortController | null>(null);
  const cmpRef = useRef<PdfComparison | null>(null);
  const mounted = useRef(true);

  useEffect(() => () => {
    mounted.current = false;
    runRef.current?.abort();
    cmpRef.current?.close();
  }, []);
  useEffect(() => {
    const stop = () => runRef.current?.abort();
    signal.addEventListener('abort', stop);
    return () => signal.removeEventListener('abort', stop);
  }, [signal]);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError('');
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) {
        setError(`“${f.name}” isn’t a PDF. Choose a .pdf file.`);
        return;
      }
      setFile({ name: f.name, bytes });
      setPw((p) => ({ ...p, revised: '' }));
    } catch {
      setError(`Couldn’t read “${f.name}”.`);
    }
  };

  const compare = async (passwords = pw) => {
    if (!file) return;
    cmpRef.current?.close();
    cmpRef.current = null;
    const ac = new AbortController();
    runRef.current = ac;
    setError('');
    setPhase({ k: 'reading', done: 0, total: 0 });
    setBusy(true);
    try {
      const current = await ctx.getBytes();
      const { comparePdfs } = await import('@casualoffice/pdf/tools/compare');
      const [a, b] = openIsOriginal ? [current, file.bytes] : [file.bytes, current];
      const cmp = await comparePdfs(a, b, {
        signal: ac.signal,
        passwordA: openIsOriginal ? passwords.original : passwords.revised,
        passwordB: openIsOriginal ? passwords.revised : passwords.original,
        onProgress: (done, total) => { if (mounted.current) setPhase({ k: 'reading', done, total }); },
      });
      if (!mounted.current || ac.signal.aborted) { cmp.close(); return; }
      cmpRef.current = cmp;
      setPhase({ k: 'result', cmp });
    } catch (e) {
      if (!mounted.current) return;
      const err = e as Error & { which?: 'original' | 'revised' };
      if (err.name === 'CompareCancelled' || ac.signal.aborted) { setPhase({ k: 'pick' }); return; }
      if (err.name === 'PdfPasswordError') {
        // `which` is in A/B terms; map back to "open document" vs "chosen file".
        const isOpenDoc = (err.which === 'original') === openIsOriginal;
        const which = isOpenDoc ? 'original' : 'revised';
        setPwInput('');
        setPhase({ k: 'password', which, wrong: !!passwords[which] });
        return;
      }
      setError('Couldn’t compare these files. One of them may be damaged.');
      setPhase({ k: 'pick' });
    } finally {
      if (runRef.current === ac) runRef.current = null;
      setBusy(false);
    }
  };

  if (phase.k === 'reading') {
    const pct = phase.total ? Math.round((phase.done / phase.total) * 100) : 0;
    return (
      <div className="tool-panel">
        <div className="tool-progress" role="progressbar" aria-label="Comparing" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span className="tool-progress__track"><span style={{ width: `${pct}%` }} /></span>
          <span>{phase.total ? `Reading page ${phase.done} of ${phase.total}` : 'Opening files…'}</span>
        </div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => runRef.current?.abort()}>Cancel</button>
        </div>
      </div>
    );
  }

  if (phase.k === 'password') {
    const label = phase.which === 'revised' ? `“${file?.name}”` : 'The open document';
    const submit = () => {
      if (!pwInput) return;
      const next = { ...pw, [phase.which]: pwInput };
      setPw(next);
      void compare(next);
    };
    return (
      <form className="tool-panel" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <p className="tool-note">{label} is password-protected. Enter its password to compare it. It stays on this device.</p>
        <PasswordField id={`${uid}-cpw`} label="Password" value={pwInput} onChange={setPwInput} autoFocus invalid={phase.wrong} autoComplete="current-password" />
        {phase.wrong && <div className="tool-error" role="alert">That password didn’t work. Check it and try again.</div>}
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => setPhase({ k: 'pick' })}>Back</button>
          <button type="submit" className="signdlg__btn signdlg__btn--primary" disabled={!pwInput}>Compare</button>
        </div>
      </form>
    );
  }

  if (phase.k === 'result') {
    return (
      <CompareResult
        cmp={phase.cmp}
        names={openIsOriginal ? [ctx.baseName, file?.name ?? 'Other PDF'] : [file?.name ?? 'Other PDF', ctx.baseName]}
        onBack={() => { cmpRef.current?.close(); cmpRef.current = null; setPhase({ k: 'pick' }); }}
        setBusy={setBusy}
      />
    );
  }

  return (
    <form className="tool-panel" onSubmit={(e) => { e.preventDefault(); void compare(); }}>
      <p className="tool-note">Compare the open document with another version to see what changed — words added or removed, and anything that looks different on the page.</p>
      <div className="tool-field">
        <span className="tool-field__label">PDF to compare with</span>
        <div className="cmp-pick">
          <button type="button" className="signdlg__btn" onClick={() => fileRef.current?.click()}>{file ? 'Choose another…' : 'Choose PDF…'}</button>
          <span className="cmp-pick__name">{file ? file.name : 'No file chosen'}</span>
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden aria-label="PDF to compare with" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      </div>
      <fieldset className="tool-fieldset">
        <legend className="tool-field__label">The open document is</legend>
        <div className="tool-options">
          <label className="tool-option">
            <span><input type="radio" name={`${uid}-role`} checked={openIsOriginal} onChange={() => setOpenIsOriginal(true)} /> The original</span>
            <span className="tool-hint">The chosen file is the newer version.</span>
            <span className="tool-option__badge">Recommended</span>
          </label>
          <label className="tool-option">
            <span><input type="radio" name={`${uid}-role`} checked={!openIsOriginal} onChange={() => setOpenIsOriginal(false)} /> The newer version</span>
            <span className="tool-hint">The chosen file is the original.</span>
          </label>
        </div>
      </fieldset>
      {error && <div className="tool-error" role="alert">{error}</div>}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={() => ctx.close()}>Cancel</button>
        <button type="submit" className="signdlg__btn signdlg__btn--primary" disabled={!file}>Compare</button>
      </div>
    </form>
  );
}

function CompareResult({ cmp, names, onBack, setBusy }: { cmp: PdfComparison; names: [string, string]; onBack: () => void; setBusy: (b: boolean) => void }) {
  const uid = useId();
  const [tab, setTab] = useState<'text' | 'visual'>('text');
  const { text } = cmp;
  const pageCount = Math.max(cmp.pageCountA, cmp.pageCountB, 1);
  const firstChangedPage = text.changes[0]?.pageB ?? 0;
  const [page, setPage] = useState(firstChangedPage);
  const [focus, setFocus] = useState<number | null>(null);
  const diffRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focus === null) return;
    const el = diffRef.current?.querySelector<HTMLElement>(`[data-change="${focus}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focus, page]);

  const pagesDiff = cmp.pageCountB - cmp.pageCountA;
  const textPageCount = Math.max(cmp.pageCountB, 1);
  const textPage = Math.min(page, textPageCount - 1);
  const segs = text.pages[textPage] ?? [];

  return (
    <div className="tool-panel cmp">
      <div className="cmp-summary" role="status">
        <strong>{text.changes.length === 0 ? 'No text changes found' : `${text.changes.length} text change${text.changes.length === 1 ? '' : 's'}`}</strong>
        <span className="tool-hint">
          Original “{clip(names[0], 40)}” · {cmp.pageCountA} page{cmp.pageCountA === 1 ? '' : 's'} → New “{clip(names[1], 40)}” · {cmp.pageCountB} page{cmp.pageCountB === 1 ? '' : 's'}
          {pagesDiff !== 0 && ` (${Math.abs(pagesDiff)} ${pagesDiff > 0 ? 'more' : 'fewer'})`}
        </span>
        {text.pageByPage && <span className="tool-hint">These versions are very different, so each page was compared with the page of the same number.</span>}
        {text.wordsA + text.wordsB === 0 && <span className="tool-hint">Neither file has selectable text (scanned?). Use Visual overlay, or run Recognize text first.</span>}
      </div>

      <div className="cmp-tabs" role="tablist" aria-label="Comparison mode">
        <button type="button" role="tab" id={`${uid}-t-text`} aria-selected={tab === 'text'} aria-controls={`${uid}-p-text`} className="cmp-tab" onClick={() => setTab('text')}>Text changes</button>
        <button type="button" role="tab" id={`${uid}-t-vis`} aria-selected={tab === 'visual'} aria-controls={`${uid}-p-vis`} className="cmp-tab" onClick={() => setTab('visual')}>Visual overlay</button>
      </div>

      {tab === 'text' ? (
        <div id={`${uid}-p-text`} role="tabpanel" aria-labelledby={`${uid}-t-text`} className="cmp-text">
          <ol className="cmp-changes" aria-label="Changes">
            {text.changes.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="cmp-change"
                  aria-current={focus === c.id || undefined}
                  onClick={() => { setPage(c.pageB); setFocus(c.id); }}
                >
                  <span className={`cmp-badge cmp-badge--${c.kind}`}>{KIND_LABEL[c.kind]}</span>
                  <span className="cmp-change__page">Page {c.pageB + 1}{c.pageA !== c.pageB ? ` (was ${c.pageA + 1})` : ''}</span>
                  <span className="cmp-change__text">
                    {c.removed && <del>{clip(c.removed)}</del>}
                    {c.removed && c.added && ' → '}
                    {c.added && <ins>{clip(c.added)}</ins>}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <div className="cmp-page">
            <PageNav page={textPage} count={textPageCount} onPage={(p) => { setPage(p); setFocus(null); }} label="Page in the new version" />
            <div ref={diffRef} className="cmp-diff" tabIndex={0} aria-label={`Text of page ${textPage + 1} with changes marked`}>
              {segs.length === 0 ? <span className="tool-hint">No text on this page.</span> : segs.map((s, i) => {
                const flash = s.change !== undefined && s.change === focus ? 'cmp-flash' : undefined;
                const el = s.op === 'equal' ? <span>{s.text}</span>
                  : s.op === 'insert' ? <ins data-change={s.change} className={flash}>{s.text}</ins>
                    : <del data-change={s.change} className={flash}>{s.text}</del>;
                return <Fragment key={i}>{el}{i < segs.length - 1 ? ' ' : ''}</Fragment>;
              })}
            </div>
          </div>
        </div>
      ) : (
        <div id={`${uid}-p-vis`} role="tabpanel" aria-labelledby={`${uid}-t-vis`}>
          <VisualOverlay cmp={cmp} page={Math.min(page, pageCount - 1)} pageCount={pageCount} onPage={setPage} setBusy={setBusy} />
        </div>
      )}

      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={onBack}>Compare another file</button>
      </div>
    </div>
  );
}

function PageNav({ page, count, onPage, label }: { page: number; count: number; onPage: (p: number) => void; label: string }) {
  return (
    <div className="cmp-nav" role="group" aria-label={label}>
      <button type="button" className="signdlg__btn" onClick={() => onPage(page - 1)} disabled={page <= 0} aria-label="Previous page">‹</button>
      <span>Page {page + 1} of {count}</span>
      <button type="button" className="signdlg__btn" onClick={() => onPage(page + 1)} disabled={page >= count - 1} aria-label="Next page">›</button>
    </div>
  );
}

const SCAN_WIDTH = 240;

function VisualOverlay({ cmp, page, pageCount, onPage, setBusy }: { cmp: PdfComparison; page: number; pageCount: number; onPage: (p: number) => void; setBusy: (b: boolean) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [res, setRes] = useState<PixelComparison | null>(null);
  const [err, setErr] = useState('');
  // Which pages differ visually (quick low-res scan, cancellable).
  const [scan, setScan] = useState<{ done: number; changed: number[]; running: boolean }>({ done: 0, changed: [], running: false });
  const scanAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    let off = false;
    setErr('');
    // Defer one frame so the tab paints before the (synchronous) render.
    const t = setTimeout(() => {
      try {
        const width = Math.min(1100, Math.max(600, Math.round((canvasRef.current?.parentElement?.clientWidth ?? 800) * (window.devicePixelRatio || 1))));
        const r = cmp.overlay(page, width);
        if (off) return;
        setRes(r);
        const c = canvasRef.current;
        if (c) {
          c.width = r.width;
          c.height = r.height;
          c.getContext('2d')!.putImageData(new ImageData(r.data, r.width, r.height), 0, 0);
        }
      } catch {
        if (!off) setErr('Couldn’t render this page.');
      }
    }, 16);
    return () => { off = true; clearTimeout(t); };
  }, [cmp, page]);

  useEffect(() => () => scanAbort.current?.abort(), []);

  const runScan = async () => {
    scanAbort.current?.abort();
    const ac = new AbortController();
    scanAbort.current = ac;
    setScan({ done: 0, changed: [], running: true });
    setBusy(true);
    const changed: number[] = [];
    try {
      for (let i = 0; i < pageCount; i++) {
        if (ac.signal.aborted) return;
        const r = cmp.overlay(i, SCAN_WIDTH);
        if (r.changedPixels > 4) changed.push(i);
        setScan({ done: i + 1, changed: [...changed], running: true });
        await new Promise((ok) => setTimeout(ok, 0));
      }
    } catch {
      setErr('Couldn’t scan every page.');
    } finally {
      setScan((s) => ({ ...s, running: false }));
      setBusy(false);
    }
  };

  const pct = res ? (res.ratio * 100) : 0;
  return (
    <div className="cmp-visual">
      <div className="cmp-visual__bar">
        <PageNav page={page} count={pageCount} onPage={onPage} label="Page" />
        <span className="cmp-legend">
          <span className="cmp-swatch cmp-swatch--added" aria-hidden="true" /> Only in new
          <span className="cmp-swatch cmp-swatch--removed" aria-hidden="true" /> Only in original
          <span className="cmp-swatch cmp-swatch--same" aria-hidden="true" /> Unchanged
        </span>
      </div>
      <div className="cmp-visual__scan">
        {scan.running ? (
          <>
            <span className="tool-progress__track" aria-hidden="true"><span style={{ width: `${(scan.done / pageCount) * 100}%` }} /></span>
            <span role="status">Checking page {scan.done} of {pageCount}…</span>
            <button type="button" className="signdlg__btn" onClick={() => scanAbort.current?.abort()}>Cancel</button>
          </>
        ) : scan.done > 0 ? (
          <span role="status">
            {scan.changed.length === 0 ? 'No visual differences found' : 'Pages that look different:'}{' '}
            {scan.changed.map((p) => (
              <button key={p} type="button" className="cmp-chip" aria-current={p === page || undefined} onClick={() => onPage(p)}>{p + 1}</button>
            ))}
            {scan.done < pageCount && ` (checked ${scan.done} of ${pageCount})`}
          </span>
        ) : (
          <button type="button" className="signdlg__btn" onClick={() => void runScan()}>Find pages that look different</button>
        )}
      </div>
      {err && <div className="tool-error" role="alert">{err}</div>}
      <p className="tool-hint" role="status">
        {res ? (res.changedPixels === 0 ? 'This page looks identical in both versions.' : `${res.regions.length} changed area${res.regions.length === 1 ? '' : 's'} on this page (${pct < 0.1 ? '<0.1' : pct.toFixed(1)}% of its content).`) : 'Rendering…'}
        {page >= cmp.pageCountA && ' This page doesn’t exist in the original.'}
        {page >= cmp.pageCountB && ' This page doesn’t exist in the new version.'}
      </p>
      <div className="cmp-canvas">
        <canvas ref={canvasRef} role="img" aria-label={`Overlay of page ${page + 1}: green is only in the new version, red only in the original`} />
        {res?.regions.map((r, i) => (
          <span key={i} className="cmp-region" style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }} aria-hidden="true" />
        ))}
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'compare',
  title: 'Compare',
  description: 'See what changed between two versions of a PDF',
  icon: 'compare',
  category: 'edit',
  Panel: ComparePanel,
};
