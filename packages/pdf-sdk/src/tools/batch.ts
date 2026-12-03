// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Batch processing core (Acrobat "Action Wizard" / iLovePDF batch), pure and
 * dependency-free so it is unit-testable in Node:
 *
 *  - `runPool`: a concurrency- AND memory-bounded task queue. Tasks start in
 *    order while both the slot count and the in-flight "weight" (≈ bytes the task
 *    will hold) stay under budget; a task heavier than the whole budget runs ALONE
 *    (one big file at a time). One task failing never stops the others; each task
 *    can be cancelled on its own, or all at once.
 *  - `runChain`: runs a short ACTION (≤ 5 steps) over one file — each step maps
 *    every PDF the previous step produced; non-PDF outputs (images) pass through.
 *  - naming patterns (`{name}-compressed`), saved-action (de)serialisation with
 *    secrets stripped, and the options-schema type the UI generates forms from.
 *
 * Files never leave the device; nothing here touches the network or the DOM.
 */

// ── Options schema (forms are generated from this) ───────────────────────────

export type BatchField =
  | { key: string; label: string; type: 'select'; options: { value: string; label: string }[]; help?: string }
  | { key: string; label: string; type: 'number'; min?: number; max?: number; step?: number; help?: string }
  | { key: string; label: string; type: 'text'; placeholder?: string; help?: string; required?: boolean }
  /** Never persisted in a saved action; asked again on each run. */
  | { key: string; label: string; type: 'password'; help?: string; required?: boolean }
  | { key: string; label: string; type: 'checkbox'; help?: string };

export type BatchOptions = Record<string, string | number | boolean>;

/** One file going through a chain. */
export interface BatchInput {
  /** File name WITHOUT extension. */
  name: string;
  bytes: Uint8Array;
  mime?: string;
}

/** One file a step (or chain) produced. */
export interface BatchOutput {
  /** Name without extension (the step may add a part label, e.g. `report-p1-3`). */
  name: string;
  /** Extension without the dot: `pdf`, `jpg`, `png`. */
  ext: string;
  bytes: Uint8Array;
  /** Part label for multi-output steps (`p1-3`, `page-2`), used by `{part}`. */
  part?: string;
  /** Page count, when cheaply known. */
  pages?: number;
}

export interface StepContext {
  signal: AbortSignal;
  /** 0–1 within this step. */
  onProgress(fraction: number, label?: string): void;
}

export interface ChainStep { id: string; options: BatchOptions }

export const MAX_STEPS = 5;

/** A plain-language failure the UI can show as-is. */
export class BatchError extends Error {
  constructor(message: string) { super(message); this.name = 'BatchError'; }
}

export function abortError(): Error {
  const e = new Error('Cancelled.');
  e.name = 'AbortError';
  return e;
}

export const isAbort = (e: unknown): boolean => (e as Error)?.name === 'AbortError';

/** Map any thrown value to a short message a person can act on. */
export function plainReason(e: unknown): string {
  if (isAbort(e)) return 'Cancelled.';
  const raw = e instanceof Error ? e.message : String(e ?? '');
  if (/out of memory|allocation failed|array buffer allocation|RangeError: Invalid typed array length/i.test(raw)) {
    return 'Not enough memory to process this file. Try it on its own, or close other tabs.';
  }
  // Engine messages are already plain sentences; anything that looks like a stack
  // trace or a bare token is not.
  if (raw && raw.length < 240 && /\s/.test(raw) && !/^\w+Error:|at \S+ \(|undefined|null|\bNaN\b/.test(raw)) return raw;
  return 'This file couldn’t be processed. It may be damaged or use features this tool doesn’t support.';
}

// ── Pool ─────────────────────────────────────────────────────────────────────

export type TaskStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface PoolTask<T> {
  id: string;
  /** Estimated bytes held while running (input size × engine overhead). */
  weight: number;
  run(signal: AbortSignal): Promise<T>;
}

export interface PoolResult<T> { id: string; status: 'done' | 'error' | 'cancelled'; value?: T; error?: string; ms: number }

export interface PoolOptions {
  concurrency: number;
  /** Max summed `weight` in flight. A heavier task still runs, but alone. */
  memoryBudget: number;
  signal?: AbortSignal;
  onStatus?(id: string, status: TaskStatus, detail?: { error?: string }): void;
}

export interface PoolHandle<T> {
  /** Cancel one task (queued → skipped, running → aborted). */
  cancel(id: string): void;
  /** Resolves when every task has settled, in the tasks' original order. */
  done: Promise<PoolResult<T>[]>;
  /** Diagnostics (tests): highest concurrent weight / count seen. */
  stats: { peakWeight: number; peakRunning: number };
}

export function runPool<T>(tasks: PoolTask<T>[], opts: PoolOptions): PoolHandle<T> {
  const concurrency = Math.max(1, Math.floor(opts.concurrency));
  const budget = Math.max(1, opts.memoryBudget);
  const results = new Map<string, PoolResult<T>>();
  const controllers = new Map<string, AbortController>();
  const cancelled = new Set<string>();
  const queue = [...tasks];
  const stats = { peakWeight: 0, peakRunning: 0 };
  let running = 0;
  let weight = 0;
  let resolveDone!: (r: PoolResult<T>[]) => void;
  const done = new Promise<PoolResult<T>[]>((r) => { resolveDone = r; });

  const settle = (id: string, r: PoolResult<T>) => {
    results.set(id, r);
    opts.onStatus?.(id, r.status, r.error ? { error: r.error } : undefined);
  };
  const finishIfIdle = () => {
    if (running === 0 && queue.length === 0) resolveDone(tasks.map((t) => results.get(t.id)!));
  };

  const pump = () => {
    while (queue.length) {
      const next = queue[0]!;
      if (cancelled.has(next.id) || opts.signal?.aborted) {
        queue.shift();
        settle(next.id, { id: next.id, status: 'cancelled', ms: 0 });
        continue;
      }
      // Head-of-line order: a heavy task waits for the pool to drain, then runs
      // alone — small tasks behind it don't overtake (predictable + bounded).
      const fits = running === 0 || (running < concurrency && weight + next.weight <= budget);
      if (!fits) break;
      queue.shift();
      start(next);
    }
    finishIfIdle();
  };

  const start = (task: PoolTask<T>) => {
    const ac = new AbortController();
    controllers.set(task.id, ac);
    running++;
    weight += task.weight;
    stats.peakRunning = Math.max(stats.peakRunning, running);
    stats.peakWeight = Math.max(stats.peakWeight, weight);
    opts.onStatus?.(task.id, 'running');
    const t0 = Date.now();
    let p: Promise<T>;
    try { p = Promise.resolve(task.run(ac.signal)); } catch (e) { p = Promise.reject(e); }
    p.then(
      (value) => {
        if (ac.signal.aborted) settle(task.id, { id: task.id, status: 'cancelled', ms: Date.now() - t0 });
        else settle(task.id, { id: task.id, status: 'done', value, ms: Date.now() - t0 });
      },
      (e) => {
        if (ac.signal.aborted || isAbort(e)) settle(task.id, { id: task.id, status: 'cancelled', ms: Date.now() - t0 });
        else settle(task.id, { id: task.id, status: 'error', error: plainReason(e), ms: Date.now() - t0 });
      },
    ).finally(() => {
      controllers.delete(task.id);
      running--;
      weight -= task.weight;
      pump();
    });
  };

  const cancel = (id: string) => {
    cancelled.add(id);
    controllers.get(id)?.abort();
    // A queued task is settled when the pump reaches it; settle it now if the
    // pool is otherwise blocked so the UI updates immediately.
    const i = queue.findIndex((t) => t.id === id);
    if (i >= 0) {
      queue.splice(i, 1);
      settle(id, { id, status: 'cancelled', ms: 0 });
      finishIfIdle();
    }
  };
  const onAbortAll = () => {
    for (const t of [...queue]) cancel(t.id);
    for (const ac of controllers.values()) ac.abort();
  };
  if (opts.signal) {
    if (opts.signal.aborted) queueMicrotask(onAbortAll);
    else opts.signal.addEventListener('abort', onAbortAll, { once: true });
  }
  for (const t of tasks) opts.onStatus?.(t.id, 'queued');
  queueMicrotask(pump);
  return { cancel, done, stats };
}

/** Pool size from the device: leave a core for the UI, cap at 4 (each worker
 *  holds a whole PDF in memory). */
export function defaultConcurrency(hardwareConcurrency?: number): number {
  const hw = Number.isFinite(hardwareConcurrency) && hardwareConcurrency! > 0 ? hardwareConcurrency! : 2;
  return Math.max(1, Math.min(4, hw - 1));
}

/** In-flight memory budget (bytes) from `navigator.deviceMemory` (GB, coarse). */
export function defaultMemoryBudget(deviceMemoryGb?: number): number {
  const gb = Number.isFinite(deviceMemoryGb) && deviceMemoryGb! > 0 ? deviceMemoryGb! : 4;
  // ~1/16 of RAM, between 128 MB and 768 MB.
  return Math.round(Math.min(768, Math.max(128, (gb * 1024) / 16)) * 1024 * 1024);
}

/** Engines hold several copies of a PDF (parsed objects + output buffer). */
export const WEIGHT_FACTOR = 6;
export const taskWeight = (bytes: number): number => Math.max(1, bytes) * WEIGHT_FACTOR;

// ── Chain ────────────────────────────────────────────────────────────────────

export type StepRunner = (input: BatchInput, step: ChainStep, ctx: StepContext) => Promise<BatchOutput[]>;

/** What one step of the chain did to a file (for the summary table). */
export interface StepReport { id: string; notes: string[]; bytesIn: number; bytesOut: number }

export interface ChainResult {
  outputs: BatchOutput[];
  /** File-level remarks (e.g. "opened with its password"). */
  notes: string[];
  /** One entry per step, in order (set by `processFile`). */
  steps?: StepReport[];
}

/**
 * One short line per file: every step's outcome, and — when the file got
 * bigger — which step added the bytes, so "1.1 KB → 1.7 KB" next to
 * "Compress: already optimised" never reads as a contradiction.
 */
export function summarizeSteps(steps: StepReport[], title: (id: string) => string, fmt: (bytes: number) => string): string {
  const parts = steps.map((s) => `${title(s.id)}: ${s.notes.join(', ') || 'done'}`);
  const first = steps[0], last = steps[steps.length - 1];
  if (first && last && last.bytesOut > first.bytesIn) {
    const growers = steps.filter((s) => s.bytesOut > s.bytesIn).sort((a, b) => (b.bytesOut - b.bytesIn) - (a.bytesOut - a.bytesIn));
    if (growers.length) {
      const names = growers.slice(0, 2).map((s) => title(s.id).toLowerCase()).join(' and ');
      parts.push(`+${fmt(last.bytesOut - first.bytesIn)} from ${names}`);
    }
  }
  return parts.join(' · ');
}

const isPdfOut = (o: BatchOutput) => o.ext.toLowerCase() === 'pdf';

/**
 * Run `steps` over one input. Each step maps every PDF the previous one made
 * (so Split → Compress compresses every part); image outputs pass through.
 * `notes` collects non-fatal remarks steps report via the `note` field of an
 * error-free run (e.g. "already optimised").
 */
export async function runChain(
  input: BatchInput,
  steps: ChainStep[],
  runStep: StepRunner,
  ctx: { signal: AbortSignal; onProgress?(fraction: number, label?: string): void; notes?: string[] },
): Promise<ChainResult> {
  if (steps.length === 0) throw new BatchError('Choose at least one step.');
  if (steps.length > MAX_STEPS) throw new BatchError(`An action can have at most ${MAX_STEPS} steps.`);
  const notes = ctx.notes ?? [];
  let current: BatchOutput[] = [{ name: input.name, ext: 'pdf', bytes: input.bytes }];
  for (let s = 0; s < steps.length; s++) {
    if (ctx.signal.aborted) throw abortError();
    const step = steps[s]!;
    const pdfs = current.filter(isPdfOut);
    const passthrough = current.filter((o) => !isPdfOut(o));
    if (pdfs.length === 0) throw new BatchError(`Step ${s + 1} needs a PDF, but the previous step produced images only.`);
    const next: BatchOutput[] = [];
    for (let k = 0; k < pdfs.length; k++) {
      const src = pdfs[k]!;
      const out = await runStep({ name: src.name, bytes: src.bytes }, step, {
        signal: ctx.signal,
        onProgress: (f, label) => ctx.onProgress?.((s + (k + Math.min(1, Math.max(0, f))) / pdfs.length) / steps.length, label),
      });
      if (ctx.signal.aborted) throw abortError();
      for (const o of out) next.push({ ...o, part: o.part ?? src.part });
    }
    current = [...passthrough, ...next];
    ctx.onProgress?.((s + 1) / steps.length);
  }
  return { outputs: current, notes };
}

// ── Naming ───────────────────────────────────────────────────────────────────

/** Strip characters illegal in file names on common OSes. */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '') || 'document';
}

export interface NameVars {
  /** Original input file name without extension. */
  name: string;
  /** 1-based position in the batch. */
  n: number;
  total: number;
  ext: string;
  part?: string;
  date?: Date;
}

/**
 * `{name}` original name · `{n}` position (zero-padded to the batch size) ·
 * `{date}` YYYY-MM-DD · `{part}` part label (split pages / image page). A
 * multi-part output whose pattern has no `{part}` gets `-{part}` appended so
 * names stay distinct. The extension is always the output's real type.
 */
export function applyNamePattern(pattern: string, v: NameVars): string {
  const pad = String(v.total).length;
  const d = v.date ?? new Date();
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let p = (pattern || '{name}').replace(/\.(pdf|zip|jpe?g|png)$/i, '');
  if (v.part && !/\{part\}/i.test(p)) p += '-{part}';
  const stem = p
    .replace(/\{name\}/gi, v.name)
    .replace(/\{n\}/gi, String(v.n).padStart(pad, '0'))
    .replace(/\{date\}/gi, ymd)
    .replace(/\{part\}/gi, v.part ?? '')
    .replace(/-+$/, '');
  return `${safeFileName(stem)}.${v.ext}`;
}

/** Default pattern for a chain: one step → `{name}-<suffix>`, else `{name}-processed`. */
export function defaultPattern(suffixes: string[]): string {
  return suffixes.length === 1 && suffixes[0] ? `{name}-${suffixes[0]}` : '{name}-processed';
}

/** Name without its extension (`Report.final.PDF` → `Report.final`). */
export function stripExt(fileName: string): string {
  return fileName.replace(/\.[^./\\]{1,5}$/, '') || fileName;
}

// ── Saved actions ────────────────────────────────────────────────────────────

export interface SavedAction {
  id: string;
  name: string;
  steps: ChainStep[];
  pattern: string;
  createdAt: number;
}

/** Remove secret values (passwords) before persisting. `secretKeys(stepId)`
 *  lists the option keys of type `password` for that step. */
export function stripSecrets(steps: ChainStep[], secretKeys: (stepId: string) => string[]): ChainStep[] {
  return steps.map((s) => {
    const options = { ...s.options };
    for (const k of secretKeys(s.id)) delete options[k];
    return { id: s.id, options };
  });
}

/** Parse persisted actions defensively: anything malformed is dropped, never thrown. */
export function parseSavedActions(json: string | null | undefined, knownStep: (id: string) => boolean): SavedAction[] {
  if (!json) return [];
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out: SavedAction[] = [];
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue;
    const { id, name, steps, pattern, createdAt } = a as Record<string, unknown>;
    if (typeof id !== 'string' || typeof name !== 'string' || !Array.isArray(steps)) continue;
    const clean: ChainStep[] = [];
    for (const s of steps) {
      if (!s || typeof s !== 'object') continue;
      const sid = (s as ChainStep).id;
      const opts = (s as ChainStep).options;
      if (typeof sid !== 'string' || !knownStep(sid)) continue;
      const o: BatchOptions = {};
      if (opts && typeof opts === 'object') {
        for (const [k, v] of Object.entries(opts)) if (['string', 'number', 'boolean'].includes(typeof v)) o[k] = v as string | number | boolean;
      }
      clean.push({ id: sid, options: o });
    }
    if (clean.length === 0 || clean.length > MAX_STEPS) continue;
    out.push({ id, name: name.slice(0, 80), steps: clean, pattern: typeof pattern === 'string' ? pattern : '{name}-processed', createdAt: typeof createdAt === 'number' ? createdAt : 0 });
  }
  return out;
}

/** Validate an action's shape for the UI: combine steps (merge) only first. */
export function validateChain(steps: ChainStep[], isCombine: (id: string) => boolean): string | null {
  if (steps.length === 0) return 'Add at least one step.';
  if (steps.length > MAX_STEPS) return `An action can have at most ${MAX_STEPS} steps.`;
  const late = steps.findIndex((s, i) => i > 0 && isCombine(s.id));
  if (late > 0) return 'Combining files (Merge, Images → PDF) must be the first step.';
  return null;
}
