// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SplitFilePlan, SplitMode, SplitOutput } from '@casualoffice/pdf/tools/split';
import type { ToolDef, ToolPanelProps } from './types';

/**
 * Split PDF — iLovePDF-style modes: custom ranges (optionally merged), every N
 * pages, extract selected pages into one PDF, one file per page. The plan is
 * previewed live; one output downloads as a PDF, several as one ZIP. The engine
 * (`@casualoffice/pdf/tools/split`, pdf-lib + fflate) is lazy-loaded on run.
 */

type ModeKind = SplitMode['kind'];

// Pure range parsing is tiny; import it eagerly-but-lazily so validation is live
// without pulling pdf-lib into the hub (pdf-lib/fflate load inside splitPdf/zipFiles).
type Engine = typeof import('@casualoffice/pdf/tools/split');
let enginePromise: Promise<Engine> | null = null;
const loadEngine = () => {
  enginePromise ??= import('@casualoffice/pdf/tools/split').catch((e) => { enginePromise = null; throw e; });
  return enginePromise;
};

const MODES: { kind: ModeKind; title: string; desc: string; recommended?: boolean }[] = [
  { kind: 'ranges', title: 'Custom ranges', desc: 'Choose the page ranges for each file', recommended: true },
  { kind: 'every', title: 'Every N pages', desc: 'Fixed-size chunks, e.g. every 2 pages' },
  { kind: 'extract', title: 'Extract pages', desc: 'Pick pages and save them as one PDF' },
  { kind: 'each', title: 'One file per page', desc: 'Every page becomes its own PDF' },
];

const pagesWord = (n: number) => (n === 1 ? '1 page' : `${n} pages`);
const filesWord = (n: number) => (n === 1 ? '1 file' : `${n} files`);
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function defaultRanges(pageCount: number): string {
  if (pageCount <= 1) return '1';
  const half = Math.ceil(pageCount / 2);
  const label = (a: number, b: number) => (a === b ? `${a}` : `${a}-${b}`);
  return `${label(1, half)}, ${label(half + 1, pageCount)}`;
}

type Phase =
  | { k: 'idle' }
  | { k: 'running'; done: number; total: number; zipping: boolean }
  | { k: 'done'; outputs: { name: string; pageCount: number; size: number }[]; fileName: string; size: number; blob: Blob }
  | { k: 'error'; message: string };

function SplitPanel({ ctx, signal }: ToolPanelProps) {
  const pageCount = ctx.pageCount;
  const [engine, setEngine] = useState<Engine | null>(null);
  const [engineError, setEngineError] = useState(false);
  const [kind, setKind] = useState<ModeKind>('ranges');
  const [rangeText, setRangeText] = useState(() => defaultRanges(pageCount));
  const [extractText, setExtractText] = useState(() => `${ctx.currentPage || 1}`);
  const [everyN, setEveryN] = useState(() => (pageCount > 2 ? '2' : '1'));
  const [mergeAll, setMergeAll] = useState(false);
  const [phase, setPhase] = useState<Phase>({ k: 'idle' });
  const runRef = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const uid = useId();

  useEffect(() => {
    mounted.current = true;
    loadEngine().then((e) => mounted.current && setEngine(e), () => mounted.current && setEngineError(true));
    return () => { mounted.current = false; runRef.current?.abort(); };
  }, []);
  useEffect(() => {
    if (phase.k === 'done') resultRef.current?.focus();
    if (phase.k === 'error') errorRef.current?.focus();
  }, [phase.k]);

  // Validate + plan on every keystroke (cheap; no pdf-lib involved).
  const { plan, inputError } = useMemo((): { plan: SplitFilePlan[]; inputError: string | null } => {
    if (!engine) return { plan: [], inputError: null };
    let mode: SplitMode;
    if (kind === 'ranges' || kind === 'extract') {
      const r = engine.parseRanges(kind === 'ranges' ? rangeText : extractText, pageCount);
      if (!r.ok) return { plan: [], inputError: r.error };
      mode = kind === 'ranges' ? { kind, ranges: r.ranges, mergeAll } : { kind, ranges: r.ranges };
    } else if (kind === 'every') {
      const t = everyN.trim();
      if (!/^\d+$/.test(t) || Number(t) < 1) return { plan: [], inputError: 'Enter a whole number of pages, 1 or more.' };
      mode = { kind, n: Number(t) };
    } else {
      mode = { kind };
    }
    return { plan: engine.planSplit(mode, pageCount, ctx.baseName), inputError: null };
  }, [engine, kind, rangeText, extractText, everyN, mergeAll, pageCount, ctx.baseName]);

  const zipName = `${engine ? engine.safeBaseName(ctx.baseName) : ctx.baseName}-split.zip`;
  const outName = plan.length === 1 ? plan[0]!.name : zipName;
  const running = phase.k === 'running';

  const run = async () => {
    if (!engine || plan.length === 0 || running) return;
    const ac = new AbortController();
    runRef.current = ac;
    const onHubAbort = () => ac.abort();
    signal.addEventListener('abort', onHubAbort);
    setPhase({ k: 'running', done: 0, total: plan.length, zipping: false });
    try {
      const bytes = await ctx.getBytes();
      const outputs: SplitOutput[] = await engine.splitPdf(bytes, plan, {
        signal: ac.signal,
        onProgress: (p) => mounted.current && setPhase({ k: 'running', done: p.done, total: p.total, zipping: false }),
      });
      let blob: Blob;
      if (outputs.length === 1) {
        blob = new Blob([outputs[0]!.bytes.slice().buffer as ArrayBuffer], { type: 'application/pdf' });
      } else {
        if (mounted.current) setPhase({ k: 'running', done: outputs.length, total: outputs.length, zipping: true });
        await new Promise((r) => setTimeout(r, 0));
        if (ac.signal.aborted) throw new engine.SplitAbortedError();
        const zip = await engine.zipFiles(outputs);
        blob = new Blob([zip.slice().buffer as ArrayBuffer], { type: 'application/zip' });
      }
      if (ac.signal.aborted) throw new engine.SplitAbortedError();
      const fileName = outputs.length === 1 ? outputs[0]!.name : zipName;
      ctx.download(blob, fileName);
      if (mounted.current) {
        setPhase({
          k: 'done',
          fileName,
          size: blob.size,
          blob,
          outputs: outputs.map((o) => ({ name: o.name, pageCount: o.pageCount, size: o.bytes.length })),
        });
      }
    } catch (e) {
      if (!mounted.current) return;
      if ((e as Error)?.name === 'AbortError') { setPhase({ k: 'idle' }); return; }
      const message = e instanceof engine.SplitError
        ? e.message
        : 'Something went wrong while splitting this PDF. Nothing was changed — please try again.';
      if (!(e instanceof engine.SplitError)) console.error('[split]', e);
      setPhase({ k: 'error', message });
    } finally {
      signal.removeEventListener('abort', onHubAbort);
      if (runRef.current === ac) runRef.current = null;
    }
  };

  if (engineError) {
    return (
      <div className="tool-panel" style={{ textAlign: 'left' }}>
        <div className="tool-error" role="alert">The split tool couldn’t load. Check your connection and try again.</div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => {
            setEngineError(false);
            loadEngine().then((e) => mounted.current && setEngine(e), () => mounted.current && setEngineError(true));
          }}>Retry</button>
        </div>
      </div>
    );
  }

  if (phase.k === 'done') {
    const many = phase.outputs.length > 1;
    return (
      <div className="tool-panel" style={{ textAlign: 'left' }}>
        <div ref={resultRef} className="tool-result" tabIndex={-1} role="status" data-testid="split-result">
          <strong>Done — {many ? `${filesWord(phase.outputs.length)} saved as` : 'saved as'} {phase.fileName}</strong> ({formatBytes(phase.size)}).
          <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.25rem' }}>
            {phase.outputs.slice(0, 8).map((o) => (
              <li key={o.name}>{o.name} — {pagesWord(o.pageCount)}, {formatBytes(o.size)}</li>
            ))}
            {phase.outputs.length > 8 && <li>…and {phase.outputs.length - 8} more</li>}
          </ul>
          <p style={{ margin: '0.5rem 0 0' }}>Check your downloads folder. Your open document wasn’t changed.</p>
        </div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => ctx.download(phase.blob, phase.fileName)}>Download again</button>
          <button type="button" className="signdlg__btn" onClick={() => setPhase({ k: 'idle' })}>Split another way</button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => ctx.close()}>Done</button>
        </div>
      </div>
    );
  }

  const tooSmall = pageCount < 2;
  const inputId = `${uid}-input`;
  const hintId = `${uid}-hint`;
  const errId = `${uid}-err`;
  const describedBy = inputError ? `${errId} ${hintId}` : hintId;
  const disabled = running;

  return (
    <form className="tool-panel" style={{ textAlign: 'left' }} onSubmit={(e) => { e.preventDefault(); void run(); }} aria-busy={running}>
      {tooSmall && <p className="tool-result" role="note">This PDF has only one page, so there’s nothing to split.</p>}
      <fieldset style={{ border: 0, margin: 0, padding: 0 }} disabled={disabled}>
        <legend className="restrictdlg__label" style={{ marginBottom: '0.5rem' }}>How do you want to split it? ({pagesWord(pageCount)})</legend>
        <div className="tool-options" role="radiogroup">
          {MODES.map((m) => (
            <label key={m.kind} className="tool-option">
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <input type="radio" name={`${uid}-mode`} value={m.kind} checked={kind === m.kind} onChange={() => setKind(m.kind)} />
                <strong>{m.title}</strong>
              </span>
              <span className="tools-hub__desc">{m.desc}</span>
              {m.recommended && <span className="tool-option__badge">Recommended</span>}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.375rem' }} disabled={disabled}>
        {(kind === 'ranges' || kind === 'extract') && (
          <>
            <label className="restrictdlg__label" htmlFor={inputId}>{kind === 'ranges' ? 'Page ranges — one file per range' : 'Pages to extract'}</label>
            <input
              id={inputId}
              className="signdlg__owncert-pass"
              type="text"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              value={kind === 'ranges' ? rangeText : extractText}
              onChange={(e) => (kind === 'ranges' ? setRangeText : setExtractText)(e.target.value)}
              aria-invalid={!!inputError}
              aria-describedby={describedBy}
              data-testid="split-ranges"
            />
            <span id={hintId} className="signdlg__owncert-hint">Separate with commas, e.g. 1-3, 5, 8- (“8-” means page 8 to the end). Pages 1–{pageCount}.</span>
            {kind === 'ranges' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.25rem' }}>
                <input type="checkbox" checked={mergeAll} onChange={(e) => setMergeAll(e.target.checked)} />
                Merge all ranges into one PDF
              </label>
            )}
          </>
        )}
        {kind === 'every' && (
          <>
            <label className="restrictdlg__label" htmlFor={inputId}>Pages per file</label>
            <input
              id={inputId}
              className="signdlg__owncert-pass"
              type="number"
              min={1}
              max={Math.max(1, pageCount)}
              step={1}
              value={everyN}
              onChange={(e) => setEveryN(e.target.value)}
              aria-invalid={!!inputError}
              aria-describedby={describedBy}
              style={{ maxWidth: '8rem' }}
              data-testid="split-every"
            />
            <span id={hintId} className="signdlg__owncert-hint">The last file may have fewer pages.</span>
          </>
        )}
        {kind === 'each' && <span id={hintId} className="signdlg__owncert-hint">Each of the {pagesWord(pageCount)} becomes its own PDF.</span>}
        {inputError && <span id={errId} className="tool-error" data-testid="split-input-error">{inputError}</span>}
      </fieldset>

      <div aria-live="polite" className="signdlg__owncert-hint" data-testid="split-preview" style={{ fontSize: 'var(--text-sm, 0.8125rem)' }}>
        {!inputError && plan.length > 0 && (
          <>
            <strong>You’ll get {plan.length === 1 ? outName : `${filesWord(plan.length)} in ${zipName}`}</strong>
            <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.25rem' }}>
              {plan.slice(0, 6).map((f) => <li key={f.name}>{f.name} — {pagesWord(f.pages.length)}</li>)}
              {plan.length > 6 && <li>…and {plan.length - 6} more</li>}
            </ul>
          </>
        )}
      </div>

      {phase.k === 'error' && (
        <div ref={errorRef} className="tool-error" role="alert" tabIndex={-1} data-testid="split-error">{phase.message}</div>
      )}

      {running ? (
        <div className="tool-progress" data-testid="split-progress">
          <span className="tool-progress__track" role="progressbar" aria-label="Splitting" aria-valuemin={0} aria-valuemax={phase.total} aria-valuenow={phase.done}>
            <span style={{ width: `${phase.total ? Math.round((phase.done / phase.total) * 100) : 0}%` }} />
          </span>
          <span aria-live="polite">{phase.zipping ? 'Packing ZIP…' : `File ${Math.min(phase.done + 1, phase.total)} of ${phase.total}`}</span>
          <button type="button" className="signdlg__btn" onClick={() => runRef.current?.abort()}>Cancel</button>
        </div>
      ) : (
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => ctx.close()}>Close</button>
          <button type="submit" className="signdlg__btn signdlg__btn--primary" disabled={!engine || tooSmall || !!inputError || plan.length === 0}>
            {phase.k === 'error' ? 'Try again' : plan.length > 1 ? `Split into ${filesWord(plan.length)}` : 'Split PDF'}
          </button>
        </div>
      )}
    </form>
  );
}

export const tool: ToolDef = {
  id: 'split',
  title: 'Split PDF',
  description: 'Separate pages into several PDFs, or pull pages out into one',
  icon: 'scissors',
  category: 'organize',
  Panel: SplitPanel,
};
