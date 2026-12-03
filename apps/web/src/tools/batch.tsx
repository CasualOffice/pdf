// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Batch mode (Acrobat "Action Wizard" / iLovePDF batch): run ONE tool or a short
 * ACTION (≤ 5 steps) over many files, on this device.
 *
 *  Files → Action (steps + generated option forms) → Output (name pattern) →
 *  sticky Run bar. Files run in a memory-bounded worker pool (one big file at a
 *  time); a failing file is reported in plain words and the rest continue.
 *  Results: summary table (in → out size, pages, time, errors), one ZIP, the
 *  files individually, or — on desktop — written into a chosen folder.
 *  Actions can be saved (localStorage, passwords never stored) and re-run.
 */
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Icon } from '@casualoffice/pdf';
import type { BatchField, BatchOptions, BatchOutput, ChainStep, SavedAction } from '@casualoffice/pdf/tools/batch';
import { TOOLS } from './registry';
import { batchSteps, secretKeys, stepProblem, withDefaults, type BatchStepDef } from './batch-catalog';
import { formatBytes, plural } from './run-ui';
import type { ToolDef, ToolPanelProps } from './types';
import './batch.css';

type Status = 'ready' | 'queued' | 'running' | 'done' | 'error' | 'cancelled';
type Security = 'checking' | 'none' | 'restricted' | 'password' | 'unreadable' | 'image';

interface Row {
  id: string;
  file: File;
  /** Name without extension. */
  name: string;
  pages?: number;
  security: Security;
  password: string;
  status: Status;
  progress: number;
  label?: string;
  error?: string;
  notes: string[];
  /** Per-step outcome line (set when the run finishes). */
  summary?: string;
  outputs: (BatchOutput & { fileName: string })[];
  ms?: number;
}

interface StepState { uid: string; id: string; options: BatchOptions; open: boolean }

const ACTIONS_KEY = 'casualpdf.batch.actions.v1';
const MAX_FILES = 200;
let uidSeq = 0;
const uid = () => `b${Date.now().toString(36)}${(uidSeq++).toString(36)}`;
const IMAGE_RE = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i;

function loadActions(known: (id: string) => boolean, parse: (j: string | null, k: (id: string) => boolean) => SavedAction[]): SavedAction[] {
  try { return parse(localStorage.getItem(ACTIONS_KEY), known); } catch { return []; }
}
function storeActions(list: SavedAction[]): boolean {
  try { localStorage.setItem(ACTIONS_KEY, JSON.stringify(list)); return true; } catch { return false; }
}

const PRESETS: { label: string; steps: string[] }[] = [
  { label: 'Compress', steps: ['compress'] },
  { label: 'OCR → Compress', steps: ['ocr', 'compress'] },
  { label: 'Compress → Page numbers', steps: ['compress', 'page-numbers'] },
  { label: 'Merge all into one', steps: ['merge'] },
  { label: 'Protect with a password', steps: ['protect'] },
];

function BatchPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const defs = useMemo(() => batchSteps(TOOLS), []);
  const defOf = (id: string) => defs.find((d) => d.id === id);
  const engine = useRef<typeof import('@casualoffice/pdf/tools/batch') | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [steps, setSteps] = useState<StepState[]>([]);
  const [pattern, setPattern] = useState<string | null>(null); // null = automatic
  const [phase, setPhase] = useState<'setup' | 'running' | 'done'>('setup');
  const [notice, setNotice] = useState<string | null>(null);
  const [actions, setActions] = useState<SavedAction[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [combined, setCombined] = useState<{ outputs: (BatchOutput & { fileName: string })[]; ms: number; error?: string } | null>(null);
  const [savedTo, setSavedTo] = useState<string | null>(null);
  const runAc = useRef<AbortController | null>(null);
  const poolRef = useRef<{ cancel(id: string): void } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const desk = typeof window !== 'undefined' ? window.__deskApp__ : undefined;
  const resultsRef = useRef<HTMLElement>(null);
  // Results replace the setup below the fold: bring them into view + focus them.
  useEffect(() => {
    if (phase !== 'done') return;
    const el = resultsRef.current;
    if (!el) return;
    el.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    el.focus({ preventScroll: true });
  }, [phase]);

  useEffect(() => {
    let live = true;
    import('@casualoffice/pdf/tools/batch').then((m) => {
      if (!live) return;
      engine.current = m;
      setActions(loadActions((id) => !!defOf(id), m.parseSavedActions));
    }, () => setNotice('Batch mode couldn’t load. Check your connection and try again.'));
    return () => { live = false; runAc.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Closing the hub cancels everything.
  useEffect(() => {
    const onAbort = () => runAc.current?.abort();
    signal.addEventListener('abort', onAbort);
    return () => signal.removeEventListener('abort', onAbort);
  }, [signal]);

  const first = steps[0] ? defOf(steps[0].id) : undefined;
  const combine = first?.batch.kind === 'combine';
  const acceptsImages = first?.batch.accepts === 'image';
  const autoPattern = engine.current?.defaultPattern(steps.map((s) => defOf(s.id)?.batch.suffix ?? '')) ?? '{name}-processed';
  const namePattern = pattern ?? autoPattern;

  const patch = (id: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));

  // ── Files ────────────────────────────────────────────────────────────────
  const addFiles = (list: FileList | File[]) => {
    const files = Array.from(list).filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf' || IMAGE_RE.test(f.name) || f.type.startsWith('image/'));
    const skipped = Array.from(list).length - files.length;
    const room = MAX_FILES - rowsRef.current.length;
    const take = files.slice(0, Math.max(0, room));
    const msgs: string[] = [];
    if (skipped) msgs.push(`${plural(skipped, 'file')} skipped (only PDFs and images can be added).`);
    if (files.length > take.length) msgs.push(`Up to ${MAX_FILES} files per batch — ${files.length - take.length} not added.`);
    setNotice(msgs.join(' ') || null);
    if (!take.length) return;
    const fresh: Row[] = take.map((f) => ({
      id: uid(), file: f, name: f.name.replace(/\.[^./\\]{1,5}$/, '') || f.name,
      security: /\.pdf$/i.test(f.name) || f.type === 'application/pdf' ? 'checking' : 'image',
      password: '', status: 'ready', progress: 0, notes: [], outputs: [],
    }));
    setRows((rs) => [...rs, ...fresh]);
    if (phase === 'done') resetResults();
    void inspect(fresh.filter((r) => r.security === 'checking'));
  };

  /** Page count + protection, one file at a time (bounded memory). */
  const inspect = async (list: Row[]) => {
    const m = await import('@casualoffice/pdf/tools/batch-steps');
    for (const r of list) {
      try {
        const bytes = new Uint8Array(await r.file.arrayBuffer());
        const pages = await m.countPdfPages(bytes);
        let security: Security = pages === undefined ? 'unreadable' : 'none';
        if (m.looksEncrypted(bytes)) {
          try {
            const { pdfSecurity } = await import('@casualoffice/pdf/tools/security');
            security = await pdfSecurity(bytes);
          } catch { security = 'unreadable'; }
        }
        patch(r.id, { pages, security });
      } catch {
        patch(r.id, { security: 'unreadable' });
      }
    }
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (phase === 'running') return;
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
  };
  const move = (i: number, d: -1 | 1) => setRows((rs) => {
    const j = i + d;
    if (j < 0 || j >= rs.length) return rs;
    const n = rs.slice();
    [n[i], n[j]] = [n[j]!, n[i]!];
    return n;
  });
  const remove = (id: string) => setRows((rs) => rs.filter((r) => r.id !== id));

  // ── Steps ────────────────────────────────────────────────────────────────
  const addStep = (id: string) => {
    const def = defOf(id);
    if (!def || steps.length >= 5) return;
    setSteps((s) => [...s.map((x) => ({ ...x, open: false })), { uid: uid(), id, options: { ...def.batch.defaults }, open: true }]);
    if (phase === 'done') resetResults();
  };
  const setOpt = (u: string, key: string, v: string | number | boolean) => setSteps((s) => s.map((x) => (x.uid === u ? { ...x, options: { ...x.options, [key]: v } } : x)));
  const moveStep = (i: number, d: -1 | 1) => setSteps((s) => {
    const j = i + d;
    if (j < 0 || j >= s.length) return s;
    const n = s.slice();
    [n[i], n[j]] = [n[j]!, n[i]!];
    return n;
  });
  const loadSteps = (list: ChainStep[], pat?: string) => {
    setSteps(list.filter((s) => defOf(s.id)).map((s, i) => ({ uid: uid(), id: s.id, options: withDefaults(defOf(s.id)!, s.options), open: i === 0 && list.length === 1 })));
    setPattern(pat && pat !== engine.current?.defaultPattern(list.map((s) => defOf(s.id)?.batch.suffix ?? '')) ? pat : null);
    if (phase === 'done') resetResults();
  };

  // ── Validation ───────────────────────────────────────────────────────────
  const problem = useMemo(() => {
    if (!steps.length) return 'Choose a tool or an Action to run.';
    const chainErr = engine.current?.validateChain(steps, (id) => defOf(id)?.batch.kind === 'combine');
    if (chainErr) return chainErr;
    for (const s of steps) { const p = stepProblem(defOf(s.id)!, s.options); if (p) return p; }
    if (!rows.length) return 'Add the files to process.';
    const want = acceptsImages ? 'image' : 'pdf';
    const wrong = rows.filter((r) => (want === 'image') !== (r.security === 'image'));
    if (wrong.length) return acceptsImages ? `${plural(wrong.length, 'file')} ${wrong.length === 1 ? 'is' : 'are'} not an image — remove ${wrong.length === 1 ? 'it' : 'them'} for Images → PDF.` : `${plural(wrong.length, 'image')} can’t go through PDF tools — start the Action with Images → PDF, or remove ${wrong.length === 1 ? 'it' : 'them'}.`;
    if (combine && rows.length < 2 && !acceptsImages) return 'Add at least two PDFs to merge.';
    if (rows.some((r) => r.security === 'checking')) return 'Checking the files…';
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, rows, acceptsImages, combine]);
  const needsPassword = rows.filter((r) => r.security === 'password' && !r.password && !(steps.find((s) => s.id === 'unlock')?.options.password));

  // ── Run ──────────────────────────────────────────────────────────────────
  const resetResults = () => {
    setCombined(null);
    setSavedTo(null);
    setPhase('setup');
    setRows((rs) => rs.map((r) => ({ ...r, status: 'ready', progress: 0, label: undefined, error: undefined, notes: [], outputs: [], ms: undefined })));
  };

  const chain = (): ChainStep[] => steps.map((s) => ({ id: s.id, options: s.options }));

  const run = async () => {
    const eng = engine.current;
    if (!eng || problem || phase === 'running') return;
    const m = await import('@casualoffice/pdf/tools/batch-steps');
    const ac = new AbortController();
    runAc.current = ac;
    setBusy(true);
    setPhase('running');
    setSteps((x) => x.map((y) => ({ ...y, open: false })));
    setNotice(null);
    setCombined(null);
    setSavedTo(null);
    const all = chain();
    const list = rowsRef.current;
    setRows((rs) => rs.map((r) => ({ ...r, status: 'queued', progress: 0, label: undefined, error: undefined, notes: [], outputs: [], ms: undefined })));
    const total = list.length;
    const nameOut = (o: BatchOutput, base: string, n: number) => eng.applyNamePattern(namePattern, { name: base, n, total, ext: o.ext, part: o.part });
    let workerOk = true;
    const runOne = async (input: { name: string; bytes: Uint8Array; password?: string }, rest: ChainStep[], s: AbortSignal, onProgress: (f: number, label?: string) => void) => {
      const inWorker = workerOk && rest.every((x) => m.WORKER_STEPS.has(x.id));
      if (inWorker) {
        try { return await m.processFileInWorker(input, rest, { signal: s, onProgress }); }
        catch (e) { if (!(e instanceof m.WorkerUnavailableError)) throw e; workerOk = false; }
      }
      return m.processFile(input, rest, { signal: s, onProgress }, false);
    };

    try {
      if (combine) {
        // Many → one: read (and decrypt) every input, combine, then run the rest.
        const t0 = Date.now();
        const inputs: { name: string; bytes: Uint8Array; mime?: string }[] = [];
        const bad = new Map<number, string>();
        for (let i = 0; i < list.length; i++) {
          if (ac.signal.aborted) break;
          const r = list[i]!;
          patch(r.id, { status: 'running', label: 'Reading…' });
          try {
            let bytes: Uint8Array = new Uint8Array(await r.file.arrayBuffer());
            if (!acceptsImages) bytes = (await m.prepareInput(bytes, r.password || String(all.find((x) => x.id === 'unlock')?.options.password ?? ''))).bytes;
            inputs.push({ name: r.name, bytes, mime: r.file.type });
          } catch (e) {
            bad.set(i, eng.plainReason(e));
            inputs.push({ name: r.name, bytes: new Uint8Array(), mime: r.file.type });
          }
        }
        const head = all[0]!;
        const outName = head.id === 'merge' ? eng.safeFileName(String(head.options.outputName || 'merged')) : `${list[0]?.name ?? 'images'}-combined`;
        const goodIdx = inputs.map((_, i) => i).filter((i) => !bad.has(i));
        if (!goodIdx.length) throw new eng.BatchError('None of the files could be read, so there was nothing to combine.');
        const res = await m.runCombineStep(goodIdx.map((i) => inputs[i]!), head, {
          name: outName, signal: ac.signal, onProgress: (f) => list.forEach((r) => patch(r.id, { progress: f * 0.6, label: 'Combining…' })),
        });
        for (const f of res.failed) bad.set(goodIdx[f.index]!, f.reason);
        let outs = res.outputs;
        const rest = all.slice(1);
        if (rest.length) {
          const next: BatchOutput[] = [];
          for (const o of outs) {
            const r = await runOne({ name: o.name, bytes: o.bytes }, rest, ac.signal, (f) => list.forEach((row) => patch(row.id, { progress: 0.6 + f * 0.4, label: 'Processing…' })));
            next.push(...r.outputs);
          }
          outs = next;
        }
        if (ac.signal.aborted) throw eng.abortError();
        const named = outs.map((o, i) => ({ ...o, fileName: outs.length === 1 && head.id === 'merge' && !rest.length && pattern === null ? `${o.name}.${o.ext}` : nameOut(o, o.name, i + 1) }));
        setCombined({ outputs: named, ms: Date.now() - t0 });
        setRows((rs) => rs.map((r) => {
          const i = list.findIndex((x) => x.id === r.id);
          return bad.has(i) ? { ...r, status: 'error', error: bad.get(i), progress: 1 } : { ...r, status: 'done', progress: 1, label: undefined };
        }));
      } else {
        const conc = all.every((x) => m.WORKER_STEPS.has(x.id)) ? eng.defaultConcurrency(navigator.hardwareConcurrency) : 1;
        const mem = eng.defaultMemoryBudget((navigator as Navigator & { deviceMemory?: number }).deviceMemory);
        const pool = eng.runPool(list.map((r, idx) => ({
          id: r.id,
          weight: eng.taskWeight(r.file.size),
          run: async (s: AbortSignal) => {
            const bytes = new Uint8Array(await r.file.arrayBuffer());
            const res = await runOne({ name: r.name, bytes, password: r.password }, all, s, (f, label) => patch(r.id, { progress: f, label }));
            return { ...res, outputs: res.outputs.map((o) => ({ ...o, fileName: nameOut(o, r.name, idx + 1) })) };
          },
        })), {
          concurrency: conc,
          memoryBudget: mem,
          signal: ac.signal,
          onStatus: (id, st, d) => patch(id, { status: st, ...(d?.error ? { error: d.error } : {}), ...(st === 'running' ? { label: 'Starting…' } : {}) }),
        });
        poolRef.current = pool;
        const results = await pool.done;
        setRows((rs) => rs.map((r) => {
          const x = results.find((y) => y.id === r.id);
          if (!x) return r;
          return { ...r, status: x.status, error: x.error, ms: x.ms, progress: x.status === 'done' ? 1 : r.progress, label: undefined, notes: x.value?.notes ?? [], summary: x.value?.steps ? eng.summarizeSteps(x.value.steps, (id) => defOf(id)?.title ?? id, formatBytes) : undefined, outputs: x.value?.outputs ?? [] };
        }));
      }
      setPhase('done');
    } catch (e) {
      if (eng.isAbort(e) || ac.signal.aborted) {
        setRows((rs) => rs.map((r) => (r.status === 'done' || r.status === 'error' ? r : { ...r, status: 'cancelled', label: undefined })));
        setPhase('done');
      } else {
        const reason = eng.plainReason(e);
        if (combine) setCombined({ outputs: [], ms: 0, error: reason });
        else setNotice(reason);
        setRows((rs) => rs.map((r) => (r.status === 'done' || r.status === 'error' ? r : { ...r, status: 'error', error: reason })));
        setPhase('done');
      }
    } finally {
      poolRef.current = null;
      if (runAc.current === ac) runAc.current = null;
      setBusy(false);
    }
  };

  const cancelAll = () => runAc.current?.abort();
  const cancelOne = (id: string) => poolRef.current?.cancel(id);

  // ── Outputs ──────────────────────────────────────────────────────────────
  const outputs = combined ? combined.outputs : rows.flatMap((r) => r.outputs);
  const doneRows = rows.filter((r) => r.status === 'done');
  const failedRows = rows.filter((r) => r.status === 'error');
  const cancelledRows = rows.filter((r) => r.status === 'cancelled');

  const downloadZip = async () => {
    const { ZipStoreWriter } = await import('@casualoffice/pdf/tools/zip-store');
    const zip = new ZipStoreWriter();
    try {
      for (const o of outputs) zip.add(o.fileName, o.bytes);
      if (failedRows.length && !combined) {
        const report = failedRows.map((r) => `${r.file.name}: ${r.error ?? 'failed'}`).join('\r\n');
        zip.add('errors.txt', new TextEncoder().encode(`These files could not be processed:\r\n${report}\r\n`));
      }
      const first = defOf(steps[steps.length - 1]?.id ?? '')?.batch.suffix ?? 'batch';
      ctx.download(zip.finish(), `${steps.length === 1 ? first : 'batch'}-${outputs.length}-files.zip`);
    } catch (e) {
      setNotice(engine.current?.plainReason(e) ?? 'The ZIP couldn’t be created.');
    }
  };
  const downloadEach = async () => {
    for (const o of outputs) {
      ctx.download(o.bytes, o.fileName);
      await new Promise((r) => setTimeout(r, 250)); // browsers drop bursts of downloads
    }
  };
  const saveToFolder = async () => {
    if (!desk || !outputs.length) return;
    try {
      const folder = await desk.pickOutputFolder(outputs[0]!.fileName);
      if (!folder) return;
      for (const o of outputs) await desk.writeOutput(folder, o.fileName, o.bytes.slice().buffer as ArrayBuffer);
      setSavedTo(folder);
      ctx.notify?.(`Saved ${plural(outputs.length, 'file')} to ${folder}`, { kind: 'success' });
    } catch (e) {
      setNotice(`Couldn’t save to that folder: ${engine.current?.plainReason(e) ?? 'unknown error'}`);
    }
  };

  // ── Saved actions ────────────────────────────────────────────────────────
  const saveAction = () => {
    const eng = engine.current;
    const name = (saving ?? '').trim();
    if (!eng || !name || !steps.length) return;
    const action: SavedAction = { id: uid(), name: name.slice(0, 80), steps: eng.stripSecrets(chain(), (id) => secretKeys(defOf(id))), pattern: namePattern, createdAt: Date.now() };
    const next = [...actions.filter((a) => a.name !== action.name), action];
    if (storeActions(next)) { setActions(next); setNotice(`Saved the Action “${action.name}”. Find it under Saved Actions.`); }
    else setNotice('This browser blocked saving (private mode or storage full). The Action still runs now.');
    setSaving(null);
  };
  const deleteAction = (id: string) => {
    const next = actions.filter((a) => a.id !== id);
    storeActions(next);
    setActions(next);
  };

  // ── Render ───────────────────────────────────────────────────────────────
  const running = phase === 'running';
  const finished = rows.filter((r) => r.status === 'done' || r.status === 'error' || r.status === 'cancelled').length;
  const totalIn = rows.reduce((a, r) => a + r.file.size, 0);
  const totalOut = outputs.reduce((a, o) => a + o.bytes.length, 0);
  const acceptAttr = acceptsImages ? 'image/*' : 'application/pdf,.pdf';
  const supportsDir = typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype;

  return (
    <div className="batch" onDragOver={(e) => { e.preventDefault(); if (!running) setOver(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(false); }} onDrop={onDrop}>
      <div className="batch__scroll">
        {/* 1 · Action */}
        <section className="batch__sec" aria-labelledby="batch-action-h">
          <div className="batch__sechead">
            <h3 id="batch-action-h" className="batch__h"><span className="batch__num" aria-hidden="true">1</span>What to do</h3>
            {actions.length > 0 && (
              <label className="batch__saved">
                <span>Saved Actions</span>
                <select data-testid="batch-saved" value="" disabled={running} onChange={(e) => { const a = actions.find((x) => x.id === e.target.value); if (a) { loadSteps(a.steps, a.pattern); setNotice(`Loaded “${a.name}”.${a.steps.some((s) => secretKeys(defOf(s.id)).length) ? ' Enter the password again — it isn’t stored.' : ''}`); } }}>
                  <option value="">Choose…</option>
                  {actions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
            )}
          </div>
          {steps.length === 0 ? (
            <>
              <p className="batch__hint">Pick one tool, or build an Action — up to 5 steps run in order on every file (for example OCR → Compress → Page numbers → Protect).</p>
              <div className="batch__presets" role="group" aria-label="Quick start">
                {PRESETS.map((p) => (
                  <button key={p.label} type="button" className="batch__chip" onClick={() => loadSteps(p.steps.map((id) => ({ id, options: {} })))}>{p.label}</button>
                ))}
              </div>
            </>
          ) : (
            <ol className="batch__steps" aria-label="Action steps">
              {steps.map((s, i) => {
                const def = defOf(s.id)!;
                const prob = stepProblem(def, s.options);
                return (
                  <li key={s.uid} className={`batch__step${prob ? ' batch__step--invalid' : ''}`} data-testid="batch-step" data-step={s.id}>
                    <div className="batch__stephead">
                      <span className="batch__stepn" aria-hidden="true">{i + 1}</span>
                      <span className="batch__stepicon"><Icon name={def.icon as never} size={16} /></span>
                      <button type="button" className="batch__steptitle" aria-expanded={s.open} aria-controls={`batch-opts-${s.uid}`} onClick={() => setSteps((x) => x.map((y) => (y.uid === s.uid ? { ...y, open: !y.open } : y)))}>
                        <strong>{def.title}</strong>
                        <span className="batch__stepsum">{prob ? 'Needs input' : def.batch.summary?.(s.options) ?? ''}</span>
                        <Icon name={s.open ? 'chevron-up' : 'chevron-down'} size={16} />
                      </button>
                      <span className="batch__iconbtns">
                        <button type="button" onClick={() => moveStep(i, -1)} disabled={i === 0 || running} aria-label={`Move ${def.title} earlier`}><Icon name="chevron-up" size={16} /></button>
                        <button type="button" onClick={() => moveStep(i, 1)} disabled={i === steps.length - 1 || running} aria-label={`Move ${def.title} later`}><Icon name="chevron-down" size={16} /></button>
                        <button type="button" onClick={() => setSteps((x) => x.filter((y) => y.uid !== s.uid))} disabled={running} aria-label={`Remove ${def.title}`}><Icon name="close" size={16} /></button>
                      </span>
                    </div>
                    {s.open && (
                      <div id={`batch-opts-${s.uid}`} className="batch__opts">
                        <OptionsForm def={def} options={s.options} disabled={running} onChange={(k, v) => setOpt(s.uid, k, v)} idPrefix={s.uid} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          <div className="batch__addrow">
            <label className="batch__add">
              <span className="batch__sr">{steps.length ? 'Add a step' : 'Choose a tool'}</span>
              <select data-testid="batch-add-step" value="" disabled={running || steps.length >= 5} onChange={(e) => e.target.value && addStep(e.target.value)}>
                <option value="">{steps.length >= 5 ? 'Maximum 5 steps' : steps.length ? '+ Add a step…' : 'Choose a tool…'}</option>
                {defs.map((d) => {
                  const lateCombine = steps.length > 0 && d.batch.kind === 'combine';
                  return <option key={d.id} value={d.id} disabled={lateCombine}>{d.title}{lateCombine ? ' (first step only)' : ''}</option>;
                })}
              </select>
            </label>
            {steps.length > 0 && (saving === null ? (
              <button type="button" className="batch__link" disabled={running} onClick={() => setSaving(steps.map((s) => defOf(s.id)?.title).join(' → '))}>Save as a reusable Action</button>
            ) : (
              <form className="batch__saveform" onSubmit={(e) => { e.preventDefault(); saveAction(); }}>
                <label className="batch__sr" htmlFor="batch-action-name">Action name</label>
                <input id="batch-action-name" autoFocus value={saving} maxLength={80} onChange={(e) => setSaving(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setSaving(null); } }} />
                <button type="submit" className="batch__smallbtn batch__smallbtn--primary" disabled={!saving.trim()}>Save</button>
                <button type="button" className="batch__smallbtn" onClick={() => setSaving(null)}>Cancel</button>
              </form>
            ))}
          </div>
          {actions.length > 0 && steps.length === 0 && (
            <ul className="batch__actionlist" aria-label="Saved Actions">
              {actions.map((a) => (
                <li key={a.id}>
                  <button type="button" className="batch__chip" onClick={() => loadSteps(a.steps, a.pattern)}>{a.name}</button>
                  <button type="button" className="batch__x" aria-label={`Delete the Action ${a.name}`} onClick={() => deleteAction(a.id)}><Icon name="trash" size={14} /></button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 2 · Files */}
        <section className="batch__sec" aria-labelledby="batch-files-h">
          <div className="batch__sechead">
            <h3 id="batch-files-h" className="batch__h"><span className="batch__num" aria-hidden="true">2</span>Files {rows.length > 0 && <span className="batch__count">{plural(rows.length, 'file')} · {formatBytes(totalIn)}</span>}</h3>
            <span className="batch__filebtns">
              <button type="button" className="batch__smallbtn" disabled={running} onClick={() => fileInput.current?.click()}><Icon name="file-plus" size={16} /> Add files</button>
              {supportsDir && <button type="button" className="batch__smallbtn" disabled={running} onClick={() => folderInput.current?.click()}><Icon name="open" size={16} /> Add a folder</button>}
              {rows.length > 0 && <button type="button" className="batch__smallbtn" disabled={running} onClick={() => { setRows([]); resetResults(); }}>Clear</button>}
            </span>
            <input ref={fileInput} type="file" multiple accept={acceptAttr} hidden onChange={onPick} data-testid="batch-file-input" />
            <input ref={folderInput} type="file" multiple hidden onChange={onPick} {...({ webkitdirectory: '' } as object)} />
          </div>
          {rows.length === 0 ? (
            <button type="button" className={`batch__drop${over ? ' batch__drop--over' : ''}`} onClick={() => fileInput.current?.click()} disabled={running}>
              <Icon name="file-plus" size={24} />
              <strong>{acceptsImages ? 'Drop images here, or choose them' : 'Drop PDFs here, or choose files'}</strong>
              <span>Add as many as you like (up to {MAX_FILES}){supportsDir ? ', or a whole folder' : ''}. Everything is processed on this device — nothing is uploaded.</span>
            </button>
          ) : (
            <div className={`batch__tablewrap${over ? ' batch__drop--over' : ''}`}>
              <table className="batch__table" data-testid="batch-files">
                <caption className="batch__sr">Files to process, in order</caption>
                <thead>
                  <tr><th scope="col">#</th><th scope="col">File</th><th scope="col" className="batch__num-col">Size</th><th scope="col" className="batch__num-col">Pages</th><th scope="col">Status</th><th scope="col"><span className="batch__sr">Actions</span></th></tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.id} data-testid="batch-row" data-status={r.status} className={`batch__row batch__row--${r.status}`}>
                      <td className="batch__idx">{i + 1}</td>
                      <td className="batch__fname"><span title={r.file.name}>{r.file.name}</span>
                        {r.security === 'password' && (
                          <label className="batch__pw">
                            <Icon name="lock" size={14} />
                            <span className="batch__sr">Password for {r.file.name}</span>
                            <input type="password" placeholder="Password to open" value={r.password} disabled={running} autoComplete="off" data-testid="batch-row-password" onChange={(e) => patch(r.id, { password: e.target.value })} />
                          </label>
                        )}
                      </td>
                      <td className="batch__num-col">{formatBytes(r.file.size)}</td>
                      <td className="batch__num-col">{r.pages ?? (r.security === 'checking' ? '…' : '—')}{r.pages != null && <span className="batch__ponly"> {r.pages === 1 ? 'page' : 'pages'}</span>}</td>
                      <td className="batch__status"><StatusCell r={r} /></td>
                      <td className="batch__rowbtns">
                        {r.status === 'running' || r.status === 'queued' ? (
                          <button type="button" className="batch__smallbtn" onClick={() => cancelOne(r.id)} disabled={combine} aria-label={`Cancel ${r.file.name}`}>Cancel</button>
                        ) : (
                          <span className="batch__iconbtns">
                            <button type="button" onClick={() => move(i, -1)} disabled={i === 0 || running} aria-label={`Move ${r.file.name} up`}><Icon name="chevron-up" size={16} /></button>
                            <button type="button" onClick={() => move(i, 1)} disabled={i === rows.length - 1 || running} aria-label={`Move ${r.file.name} down`}><Icon name="chevron-down" size={16} /></button>
                            <button type="button" onClick={() => remove(r.id)} disabled={running} aria-label={`Remove ${r.file.name}`}><Icon name="close" size={16} /></button>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {needsPassword.length > 0 && !running && phase !== 'done' && (
            <p className="batch__warn" role="note">{plural(needsPassword.length, 'file')} {needsPassword.length === 1 ? 'needs its' : 'need their'} password — type {needsPassword.length === 1 ? 'it' : 'them'} next to the file, or {needsPassword.length === 1 ? 'it' : 'they'} will be reported as not processed.</p>
          )}
        </section>

        {/* 3 · Output */}
        {steps.length > 0 && (
          <section className="batch__sec" aria-labelledby="batch-out-h">
            <div className="batch__sechead">
              <h3 id="batch-out-h" className="batch__h"><span className="batch__num" aria-hidden="true">3</span>Output names</h3>
            </div>
            <div className="batch__naming">
              <label className="batch__field">
                <span>Name pattern</span>
                <input data-testid="batch-pattern" value={namePattern} disabled={running} onChange={(e) => setPattern(e.target.value)} spellCheck={false} />
              </label>
              {pattern !== null && <button type="button" className="batch__link" onClick={() => setPattern(null)}>Reset</button>}
            </div>
            <p className="batch__hint">
              <code>{'{name}'}</code> original name · <code>{'{n}'}</code> number in the list · <code>{'{date}'}</code> today · <code>{'{part}'}</code> page/part. Example: <strong>{engine.current?.applyNamePattern(namePattern, { name: rows[0]?.name ?? 'report', n: 1, total: Math.max(1, rows.length), ext: lastExt(steps) }) ?? ''}</strong>
            </p>
          </section>
        )}

        {/* Results */}
        {phase === 'done' && (
          <section ref={resultsRef} tabIndex={-1} className="batch__sec batch__results" aria-labelledby="batch-res-h" data-testid="batch-summary">
            <h3 id="batch-res-h" className="batch__h">Results</h3>
            <p className="batch__resline" role="status">
              {combine
                ? combined?.error ? <span className="batch__err">{combined.error}</span> : <>{plural(rows.length - failedRows.length, 'file')} combined into {plural(outputs.length, 'file')} · {formatBytes(totalIn)} → {formatBytes(totalOut)}{failedRows.length ? <> · <span className="batch__err">{plural(failedRows.length, 'file')} skipped</span></> : null}</>
                : <>{doneRows.length} of {plural(rows.length, 'file')} processed{failedRows.length ? <> · <span className="batch__err">{failedRows.length} failed</span></> : null}{cancelledRows.length ? ` · ${cancelledRows.length} cancelled` : ''} · {plural(outputs.length, 'output')} · {formatBytes(doneRows.reduce((a, r) => a + r.file.size, 0))} → {formatBytes(totalOut)}</>}
            </p>
            {!combine && (
              <div className="batch__tablewrap">
                <table className="batch__table batch__table--summary">
                  <caption className="batch__sr">Summary per file</caption>
                  <thead><tr><th scope="col">File</th><th scope="col" className="batch__num-col">In → out</th><th scope="col" className="batch__num-col">Pages</th><th scope="col" className="batch__num-col">Time</th><th scope="col">Result</th></tr></thead>
                  <tbody>
                    {rows.map((r) => {
                      const out = r.outputs.reduce((a, o) => a + o.bytes.length, 0);
                      const pages = r.outputs.reduce((a, o) => a + (o.pages ?? 0), 0);
                      return (
                        <tr key={r.id} data-testid="batch-summary-row" data-status={r.status}>
                          <td className="batch__fname"><span title={r.file.name}>{r.file.name}</span></td>
                          <td className="batch__num-col">{r.status === 'done' ? `${formatBytes(r.file.size)} → ${formatBytes(out)}` : formatBytes(r.file.size)}</td>
                          <td className="batch__num-col">{r.status === 'done' && pages ? pages : r.pages ?? '—'}</td>
                          <td className="batch__num-col">{r.ms != null && r.status !== 'cancelled' ? `${(r.ms / 1000).toFixed(1)} s` : '—'}</td>
                          <td>{r.status === 'done' ? <span className="batch__done" data-testid="batch-result"><span className="batch__ok">{plural(r.outputs.length, 'file')}</span>{r.summary ? ` · ${r.summary}` : ''}{r.notes.length ? ` · ${r.notes.join(' ')}` : ''}</span> : r.status === 'error' ? <span className="batch__err" data-testid="batch-error">{r.error}</span> : 'Cancelled'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {combined && combined.outputs.length > 0 && (
              <ul className="batch__outlist">
                {combined.outputs.map((o) => <li key={o.fileName}><Icon name="file" size={14} /> {o.fileName} · {formatBytes(o.bytes.length)}{o.pages ? ` · ${plural(o.pages, 'page')}` : ''}</li>)}
              </ul>
            )}
            {savedTo && <p className="batch__ok">Saved to {savedTo}</p>}
          </section>
        )}
        {notice && <p className="batch__notice" role="status">{notice}</p>}
      </div>

      {/* Sticky action bar — always visible */}
      <div className="batch__bar" data-testid="batch-bar">
        <div className="batch__barinfo" aria-live="polite">
          {running ? (
            <>
              <span>{combine ? 'Combining…' : `Processing — ${finished} of ${rows.length} done`}</span>
              <span className="tool-progress__track batch__overall" role="progressbar" aria-label="Overall progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((rows.reduce((a, r) => a + (r.status === 'queued' ? 0 : r.status === 'running' ? r.progress : 1), 0) / Math.max(1, rows.length)) * 100)}>
                <span style={{ width: `${Math.round((rows.reduce((a, r) => a + (r.status === 'queued' ? 0 : r.status === 'running' ? r.progress : 1), 0) / Math.max(1, rows.length)) * 100)}%` }} />
              </span>
            </>
          ) : phase === 'done' ? (
            <span>{outputs.length ? `${plural(outputs.length, 'file')} ready` : 'Nothing to save'}</span>
          ) : problem ? (
            <span className="batch__barproblem" data-testid="batch-problem">{problem}</span>
          ) : (
            <span>{plural(rows.length, 'file')} · {steps.map((s) => defOf(s.id)?.title).join(' → ')}</span>
          )}
        </div>
        <div className="batch__barbtns">
          {running ? (
            <button type="button" className="signdlg__btn" onClick={cancelAll} data-testid="batch-cancel-all">Cancel all</button>
          ) : phase === 'done' ? (
            <>
              <button type="button" className="signdlg__btn" onClick={resetResults}>Change</button>
              {outputs.length > 1 && <button type="button" className="signdlg__btn" onClick={downloadEach}>Download each</button>}
              {desk && outputs.length > 0 && <button type="button" className="signdlg__btn" onClick={saveToFolder}>Save to folder…</button>}
              {outputs.length === 1 ? (
                <button type="button" className="signdlg__btn signdlg__btn--primary" data-testid="batch-download" onClick={() => ctx.download(outputs[0]!.bytes, outputs[0]!.fileName)}>Download {outputs[0]!.fileName}</button>
              ) : outputs.length > 1 ? (
                <button type="button" className="signdlg__btn signdlg__btn--primary" data-testid="batch-download" onClick={downloadZip}>Download ZIP</button>
              ) : null}
            </>
          ) : (
            <button type="button" className="signdlg__btn signdlg__btn--primary" data-testid="batch-run" onClick={run} disabled={!!problem}>
              {rows.length ? `Run on ${plural(rows.length, 'file')}` : 'Run'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function lastExt(steps: StepState[]): string {
  const last = steps[steps.length - 1];
  if (last?.id === 'pdf-to-images') return String(last.options.format || 'jpg');
  return 'pdf';
}

function StatusCell({ r }: { r: Row }) {
  switch (r.status) {
    case 'ready':
      if (r.security === 'checking') return <span className="batch__muted">Checking…</span>;
      if (r.security === 'unreadable') return <span className="batch__warntext">May be damaged</span>;
      if (r.security === 'password') return <span className="batch__warntext">{r.password ? 'Password entered' : 'Needs password'}</span>;
      if (r.security === 'restricted') return <span className="batch__muted">Restricted · ready</span>;
      return <span className="batch__muted">Ready</span>;
    case 'queued': return <span className="batch__muted">Waiting…</span>;
    case 'running':
      return (
        <span className="batch__prog">
          <span className="tool-progress__track" role="progressbar" aria-label={`${r.file.name}: ${r.label ?? 'processing'}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(r.progress * 100)}>
            <span style={{ width: `${Math.max(4, Math.round(r.progress * 100))}%` }} />
          </span>
          <span className="batch__muted">{Math.round(r.progress * 100)}%</span>
        </span>
      );
    case 'done': return <span className="batch__ok"><Icon name="check" size={14} /> Done</span>;
    case 'error': return <span className="batch__err" title={r.error}>Failed</span>;
    case 'cancelled': return <span className="batch__muted">Cancelled</span>;
  }
}

/** Compact options form generated from a step's schema. */
export function OptionsForm({ def, options, onChange, disabled, idPrefix }: { def: BatchStepDef; options: BatchOptions; onChange(k: string, v: string | number | boolean): void; disabled?: boolean; idPrefix: string }) {
  return (
    <div className="batch__form">
      {(def.batch.fields as BatchField[]).map((f) => {
        const id = `${idPrefix}-${f.key}`;
        const help = 'help' in f && f.help ? <span className="batch__fhelp" id={`${id}-help`}>{f.help}</span> : null;
        const describedBy = 'help' in f && f.help ? `${id}-help` : undefined;
        if (f.type === 'checkbox') {
          return (
            <label key={f.key} className="batch__check" htmlFor={id}>
              <input id={id} type="checkbox" checked={!!options[f.key]} disabled={disabled} aria-describedby={describedBy} onChange={(e) => onChange(f.key, e.target.checked)} />
              <span>{f.label}{help}</span>
            </label>
          );
        }
        return (
          <label key={f.key} className="batch__field" htmlFor={id}>
            <span>{f.label}{'required' in f && f.required ? <span aria-hidden="true"> *</span> : null}</span>
            {f.type === 'select' ? (
              <select id={id} value={String(options[f.key] ?? '')} disabled={disabled} aria-describedby={describedBy} onChange={(e) => onChange(f.key, e.target.value)}>
                {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : f.type === 'number' ? (
              <input id={id} type="number" inputMode="numeric" min={f.min} max={f.max} step={f.step ?? 1} value={String(options[f.key] ?? '')} disabled={disabled} aria-describedby={describedBy} onChange={(e) => onChange(f.key, e.target.value === '' ? '' : Number(e.target.value))} />
            ) : (
              <input id={id} type={f.type === 'password' ? 'password' : 'text'} autoComplete={f.type === 'password' ? 'new-password' : 'off'} placeholder={'placeholder' in f ? f.placeholder : undefined} required={'required' in f ? f.required : undefined} value={String(options[f.key] ?? '')} disabled={disabled} aria-describedby={describedBy} data-testid={`batch-opt-${f.key}`} onChange={(e) => onChange(f.key, e.target.value)} />
            )}
            {help}
          </label>
        );
      })}
    </div>
  );
}

export const tool: ToolDef = {
  id: 'batch',
  title: 'Batch process',
  description: 'Run a tool or an Action (up to 5 steps) on many PDFs at once',
  icon: 'layers',
  category: 'organize',
  noDocument: true,
  Panel: BatchPanel,
};
