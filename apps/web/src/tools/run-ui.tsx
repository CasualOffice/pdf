// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * One run lifecycle for the page tools (page numbers, layout, blank pages, mix,
 * attachments): idle → working (progress + Cancel) → done | error. Cancel
 * aborts the engine where it checks the signal, and always discards a late
 * result, so a cancelled run never changes the document.
 */
import { useEffect, useRef, useState } from 'react';
import { plainError } from './pageedit-ui';

export interface RunProgress { label: string; value?: number }

export function useToolRun<T>(hubSignal: AbortSignal, setBusy: (b: boolean) => void, fallbackError: string) {
  const [phase, setPhase] = useState<'idle' | 'working' | 'done'>('idle');
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<T | null>(null);
  const acRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; acRef.current?.abort(); }, []);

  const start = async (label: string, fn: (signal: AbortSignal, report: (p: RunProgress) => void) => Promise<T>) => {
    if (acRef.current) return;
    const ac = new AbortController();
    acRef.current = ac;
    const onHub = () => ac.abort();
    hubSignal.addEventListener('abort', onHub);
    setError(null);
    setResult(null);
    setPhase('working');
    setProgress({ label });
    setBusy(true);
    try {
      // Let the progress UI paint before heavy synchronous work starts.
      await new Promise((r) => setTimeout(r, 0));
      const r = await fn(ac.signal, (p) => { if (mounted.current && !ac.signal.aborted) setProgress(p); });
      if (ac.signal.aborted || !mounted.current) return;
      setResult(r);
      setPhase('done');
    } catch (e) {
      if (!mounted.current) return;
      if (ac.signal.aborted || (e as Error)?.name === 'AbortError') { setPhase('idle'); return; }
      console.error('[tool]', e);
      setError(plainError(e, fallbackError));
      setPhase('idle');
    } finally {
      hubSignal.removeEventListener('abort', onHub);
      if (acRef.current === ac) acRef.current = null;
      setBusy(false);
      if (mounted.current) setProgress(null);
    }
  };
  const cancel = () => {
    acRef.current?.abort();
    acRef.current = null;
    setBusy(false);
    setPhase('idle');
    setProgress(null);
  };
  const reset = () => { setPhase('idle'); setResult(null); setError(null); };
  return { phase, progress, error, result, start, cancel, reset, setError };
}

/** Progress bar + Cancel button. */
export function CancellableProgress({ progress, onCancel }: { progress: RunProgress; onCancel: () => void }) {
  const v = progress.value;
  return (
    <div className="tool-progress" data-testid="tool-progress">
      <span className="tool-progress__track" role="progressbar" aria-label={progress.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v == null ? undefined : Math.round(v * 100)}>
        <span style={{ width: v == null ? '35%' : `${Math.round(v * 100)}%` }} className={v == null ? 'pe-indeterminate' : undefined} />
      </span>
      <span aria-live="polite">{progress.label}</span>
      <button type="button" className="signdlg__btn" onClick={onCancel}>Cancel</button>
    </div>
  );
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
