// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import type { CompressLevel, CompressProgress, CompressResult } from '@casualoffice/pdf/tools/compress';
import type { ToolDef, ToolPanelProps } from './types';

const LEVELS: { id: CompressLevel; title: string; hint: string; badge?: string }[] = [
  { id: 'extreme', title: 'Extreme', hint: 'Less quality, high compression' },
  { id: 'recommended', title: 'Recommended', hint: 'Good quality, good compression', badge: 'Recommended' },
  { id: 'less', title: 'Less', hint: 'High quality, less compression' },
];

const STAGE: Record<CompressProgress['stage'], string> = {
  analyse: 'Reading the document…',
  images: 'Optimising images…',
  streams: 'Tidying the file…',
  write: 'Writing the smaller file…',
};

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 2 : 1)} MB`;
}

type State =
  | { kind: 'idle' }
  | { kind: 'running'; progress: CompressProgress }
  | { kind: 'done'; result: CompressResult; level: CompressLevel }
  | { kind: 'error'; message: string };

function CompressPanel({ ctx, signal }: ToolPanelProps) {
  const [level, setLevel] = useState<CompressLevel>('recommended');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [info, setInfo] = useState<{ size: number; signed: boolean } | null>(null);
  const [replaced, setReplaced] = useState(false);
  const runRef = useRef<AbortController | null>(null);
  const firstOptionRef = useRef<HTMLInputElement>(null);

  // Size + signature check up front, so the warning shows before anything runs.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [bytes, mod] = await Promise.all([ctx.getBytes(), import('@casualoffice/pdf/tools/compress')]);
        if (live) setInfo({ size: bytes.length, signed: mod.isSignedPdf(bytes) });
      } catch { /* the run reports any real problem */ }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => runRef.current?.abort(), []);

  const run = async () => {
    const ac = new AbortController();
    runRef.current = ac;
    const onHubAbort = () => ac.abort();
    signal.addEventListener('abort', onHubAbort, { once: true });
    setReplaced(false);
    setState({ kind: 'running', progress: { stage: 'analyse', fraction: 0 } });
    try {
      const [bytes, mod] = await Promise.all([ctx.getBytes(), import('@casualoffice/pdf/tools/compress')]);
      if (ac.signal.aborted) throw new DOMException('cancelled', 'AbortError');
      const result = await mod.compressPdfInWorker(bytes, {
        level,
        signal: ac.signal,
        onProgress: (progress) => { if (!ac.signal.aborted) setState({ kind: 'running', progress }); },
      });
      setState({ kind: 'done', result, level });
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') { if (!signal.aborted) setState({ kind: 'idle' }); return; }
      const msg = e instanceof Error && e.name === 'CompressError'
        ? e.message
        : 'Something went wrong while compressing. Your document is unchanged — please try again.';
      setState({ kind: 'error', message: msg });
    } finally {
      signal.removeEventListener('abort', onHubAbort);
      if (runRef.current === ac) runRef.current = null;
    }
  };

  if (state.kind === 'running') {
    const pct = Math.round(state.progress.fraction * 100);
    return (
      <div className="tool-panel" aria-busy="true">
        <div className="tool-progress" role="status" aria-live="polite">
          <span>{STAGE[state.progress.stage]}</span>
          <div className="tool-progress__track" role="progressbar" aria-label="Compressing" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <span>{pct}%</span>
        </div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => runRef.current?.abort()}>Cancel</button>
        </div>
      </div>
    );
  }

  if (state.kind === 'done') {
    const { result } = state;
    const saved = Math.round((1 - result.size / result.originalSize) * 100);
    if (!result.improved) {
      return (
        <div className="tool-panel">
          <div className="tool-result" role="status" data-testid="compress-result">
            <strong>Already well optimised.</strong> This PDF ({formatSize(result.originalSize)}) couldn’t be made smaller at the
            “{LEVELS.find((l) => l.id === state.level)?.title}” level, so your original is kept unchanged.
          </div>
          <div className="tool-actions">
            {state.level !== 'extreme' && (
              <button type="button" className="signdlg__btn" onClick={() => { setLevel('extreme'); setState({ kind: 'idle' }); }}>Try Extreme</button>
            )}
            <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={ctx.close}>Done</button>
          </div>
        </div>
      );
    }
    const name = `${ctx.baseName}-compressed.pdf`;
    return (
      <div className="tool-panel">
        <div className="tool-result" role="status" data-testid="compress-result">
          <div style={{ fontSize: '1.25rem', fontWeight: 600 }}>
            {formatSize(result.originalSize)} → {formatSize(result.size)}
          </div>
          <div>
            Saved <strong data-testid="compress-saved">{Math.max(saved, 1)}%</strong>
            {result.images.optimized > 0 && <> · {result.images.optimized} of {result.images.total} images optimised</>}
          </div>
          {replaced && <div>The editor now shows the compressed version. Undo restores the original.</div>}
        </div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => setState({ kind: 'idle' })}>Change level</button>
          <button type="button" className="signdlg__btn" disabled={replaced} onClick={() => { ctx.replaceDocument(result.bytes); setReplaced(true); }}>
            {replaced ? 'Replaced in editor' : 'Replace in editor'}
          </button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => ctx.download(result.bytes, name)}>
            Download {name}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="tool-panel">
      <fieldset className="tool-options" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Compression level</legend>
        {LEVELS.map((l, i) => (
          <label key={l.id} className="tool-option">
            <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input
                ref={i === 0 ? firstOptionRef : undefined}
                type="radio"
                name="compress-level"
                value={l.id}
                checked={level === l.id}
                onChange={() => setLevel(l.id)}
              />
              <strong>{l.title}</strong>
              {l.badge && <span className="tool-option__badge">{l.badge}</span>}
            </span>
            <span>{l.hint}</span>
          </label>
        ))}
      </fieldset>
      {info && <p style={{ margin: 0 }}>Current size: <strong>{formatSize(info.size)}</strong>. Text and drawings stay sharp — only images and file structure are optimised.</p>}
      {info?.signed && (
        <div className="tool-error" role="alert">
          This PDF is digitally signed. Compressing rewrites the file, so the compressed copy’s signature will no longer be valid.
          The original file stays signed.
        </div>
      )}
      {state.kind === 'error' && <div className="tool-error" role="alert">{state.message}</div>}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={run}>
          {state.kind === 'error' ? 'Try again' : 'Compress PDF'}
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'compress',
  title: 'Compress PDF',
  description: 'Reduce file size while keeping text and drawings sharp',
  icon: 'fullscreen-exit',
  category: 'optimize',
  Panel: CompressPanel,
  batch: {
    suffix: 'compressed',
    defaults: { level: 'recommended' },
    fields: [{ key: 'level', label: 'Compression', type: 'select', options: LEVELS.map((l) => ({ value: l.id, label: l.hint ? `${l.title} — ${l.hint.toLowerCase()}` : l.title })), help: 'Text and drawings stay sharp; only images and file structure are optimised.' }],
    summary: (o) => LEVELS.find((l) => l.id === o.level)?.title ?? 'Recommended',
  },
};
