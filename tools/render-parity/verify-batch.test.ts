// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit tests for batch processing: the memory-bounded pool (order, concurrency,
// memory bound, cancel one/all, failure isolation), the chain runner, naming
// patterns and saved actions — plus a real pdf-lib chain (rotate → page numbers
// → split) through the step engines, no browser.
//
//   node --experimental-transform-types --test tools/render-parity/verify-batch.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import {
  runPool, runChain, applyNamePattern, defaultPattern, parseSavedActions, stripSecrets, validateChain,
  defaultConcurrency, defaultMemoryBudget, plainReason, stripExt, summarizeSteps, type PoolTask,
} from '../../packages/pdf-sdk/src/tools/batch.ts';
import { processFile, looksEncrypted, runCombineStep } from '../../packages/pdf-sdk/src/tools/batch-steps.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const abortable = (ms: number, signal: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); const e = new Error('x'); e.name = 'AbortError'; rej(e); }, { once: true });
});

test('pool: respects concurrency and returns results in input order', async () => {
  let live = 0, peak = 0;
  const tasks: PoolTask<number>[] = [5, 1, 4, 2, 3].map((d, i) => ({
    id: `t${i}`, weight: 1,
    run: async () => { live++; peak = Math.max(peak, live); await sleep(d * 5); live--; return i; },
  }));
  const h = runPool(tasks, { concurrency: 2, memoryBudget: 100 });
  const r = await h.done;
  assert.deepEqual(r.map((x) => x.value), [0, 1, 2, 3, 4]);
  assert.ok(r.every((x) => x.status === 'done'));
  assert.equal(peak, 2);
  assert.equal(h.stats.peakRunning, 2);
});

test('pool: memory bound — a big file runs alone, small ones share the budget', async () => {
  const running = new Set<string>();
  const overlaps: string[][] = [];
  const mk = (id: string, weight: number): PoolTask<void> => ({
    id, weight,
    run: async () => { running.add(id); overlaps.push([...running]); await sleep(10); running.delete(id); },
  });
  const h = runPool([mk('a', 30), mk('b', 30), mk('big', 500), mk('c', 30), mk('d', 30)], { concurrency: 4, memoryBudget: 100 });
  await h.done;
  assert.ok(h.stats.peakWeight <= 500, 'never above the single big task');
  for (const snap of overlaps) if (snap.includes('big')) assert.deepEqual(snap, ['big'], 'big runs alone');
  // Without the big task in flight, the budget (100) caps at 3 × 30.
  for (const snap of overlaps) if (!snap.includes('big')) assert.ok(snap.length <= 3);
});

test('pool: a failing task is isolated; the rest complete', async () => {
  const tasks: PoolTask<string>[] = ['ok1', 'bad', 'ok2'].map((id) => ({
    id, weight: 1,
    run: async () => { if (id === 'bad') throw new Error('This file couldn’t be read as a PDF. It may be damaged.'); return id; },
  }));
  const r = await runPool(tasks, { concurrency: 1, memoryBudget: 10 }).done;
  assert.deepEqual(r.map((x) => x.status), ['done', 'error', 'done']);
  assert.match(r[1]!.error!, /damaged/);
});

test('pool: cancel one (queued + running) and cancel all', async () => {
  const statuses: Record<string, string[]> = {};
  const tasks: PoolTask<void>[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, weight: 1, run: (s) => abortable(40, s) }));
  const h = runPool(tasks, { concurrency: 1, memoryBudget: 10, onStatus: (id, st) => { (statuses[id] ??= []).push(st); } });
  await sleep(5);
  h.cancel('a'); // running
  h.cancel('c'); // queued
  const r = await h.done;
  assert.deepEqual(r.map((x) => x.status), ['cancelled', 'done', 'cancelled', 'done']);
  assert.ok(!statuses.c!.includes('running'), 'a cancelled queued task never starts');

  const ac = new AbortController();
  const h2 = runPool(['x', 'y', 'z'].map((id) => ({ id, weight: 1, run: (s: AbortSignal) => abortable(40, s) })), { concurrency: 2, memoryBudget: 10, signal: ac.signal });
  await sleep(5);
  ac.abort();
  const r2 = await h2.done;
  assert.ok(r2.every((x) => x.status === 'cancelled'));
});

test('pool: synchronous throw inside run is a file error, not a crash', async () => {
  const r = await runPool([{ id: 'a', weight: 1, run: () => { throw new TypeError('Cannot read properties of undefined (reading "x")'); } }], { concurrency: 1, memoryBudget: 1 }).done;
  assert.equal(r[0]!.status, 'error');
  assert.doesNotMatch(r[0]!.error!, /undefined/, 'raw exceptions become a plain reason');
});

test('device-aware defaults', () => {
  assert.equal(defaultConcurrency(1), 1);
  assert.equal(defaultConcurrency(8), 4);
  assert.equal(defaultConcurrency(undefined), 1);
  assert.equal(defaultMemoryBudget(1), 128 * 1024 * 1024);
  assert.equal(defaultMemoryBudget(64), 768 * 1024 * 1024);
});

test('chain: maps each PDF output, passes images through, reports progress', async () => {
  const seen: string[] = [];
  const fractions: number[] = [];
  const r = await runChain({ name: 'doc', bytes: new Uint8Array([1]) }, [{ id: 'split', options: {} }, { id: 'stamp', options: {} }, { id: 'img', options: {} }], async (inp, step) => {
    seen.push(`${step.id}:${inp.name}`);
    if (step.id === 'split') return [{ name: 'doc', ext: 'pdf', bytes: inp.bytes, part: 'p1' }, { name: 'doc', ext: 'pdf', bytes: inp.bytes, part: 'p2' }];
    if (step.id === 'img') return [{ name: inp.name, ext: 'png', bytes: inp.bytes }];
    return [{ name: inp.name, ext: 'pdf', bytes: inp.bytes }];
  }, { signal: new AbortController().signal, onProgress: (f) => fractions.push(f) });
  assert.deepEqual(seen, ['split:doc', 'stamp:doc', 'stamp:doc', 'img:doc', 'img:doc']);
  assert.deepEqual(r.outputs.map((o) => `${o.ext}:${o.part}`), ['png:p1', 'png:p2'], 'part labels survive later steps');
  assert.equal(fractions.at(-1), 1);
  assert.ok(fractions.every((f, i) => i === 0 || f >= fractions[i - 1]! - 1e-9), 'monotonic progress');
});

test('chain: step failure and cancel propagate', async () => {
  await assert.rejects(runChain({ name: 'd', bytes: new Uint8Array() }, [{ id: 'a', options: {} }], async () => { throw new Error('boom here'); }, { signal: new AbortController().signal }), /boom/);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(runChain({ name: 'd', bytes: new Uint8Array() }, [{ id: 'a', options: {} }], async () => [], { signal: ac.signal }), (e: Error) => e.name === 'AbortError');
  await assert.rejects(runChain({ name: 'd', bytes: new Uint8Array() }, Array.from({ length: 6 }, () => ({ id: 'a', options: {} })), async () => [], { signal: new AbortController().signal }), /at most 5/);
});

test('naming patterns', () => {
  const d = new Date(2026, 11, 3);
  assert.equal(applyNamePattern('{name}-compressed', { name: 'Report', n: 1, total: 3, ext: 'pdf', date: d }), 'Report-compressed.pdf');
  assert.equal(applyNamePattern('{n}_{name}.pdf', { name: 'a', n: 7, total: 12, ext: 'pdf' }), '07_a.pdf');
  assert.equal(applyNamePattern('{name}', { name: 'a', n: 1, total: 1, ext: 'jpg', part: 'page-2' }), 'a-page-2.jpg', 'parts stay distinct');
  assert.equal(applyNamePattern('{name}-{date}', { name: 'a/b:c', n: 1, total: 1, ext: 'pdf', date: d }), 'a_b_c-2026-12-03.pdf');
  assert.equal(defaultPattern(['compressed']), '{name}-compressed');
  assert.equal(defaultPattern(['compressed', 'numbered']), '{name}-processed');
  assert.equal(stripExt('Scan.final.PDF'), 'Scan.final');
});

test('saved actions: secrets stripped, malformed input dropped', () => {
  const steps = stripSecrets([{ id: 'compress', options: { level: 'extreme' } }, { id: 'protect', options: { password: 'hunter2', allowPrint: true } }], (id) => (id === 'protect' ? ['password'] : []));
  assert.equal(steps[1]!.options.password, undefined);
  assert.equal(steps[1]!.options.allowPrint, true);
  const json = JSON.stringify([
    { id: '1', name: 'Shrink', steps, pattern: '{name}-small', createdAt: 1 },
    { id: '2', name: 'Bad', steps: [{ id: 'nope', options: {} }] },
    'garbage',
    { id: '3', name: 'Obj opts', steps: [{ id: 'rotate', options: { angle: 90, evil: { x: 1 } } }] },
  ]);
  const known = (id: string) => ['compress', 'protect', 'rotate'].includes(id);
  const parsed = parseSavedActions(json, known);
  assert.deepEqual(parsed.map((a) => a.name), ['Shrink', 'Obj opts']);
  assert.deepEqual(parsed[1]!.steps[0]!.options, { angle: 90 });
  assert.deepEqual(parseSavedActions('{not json', known), []);
  assert.equal(validateChain([{ id: 'compress', options: {} }, { id: 'merge', options: {} }], (id) => id === 'merge'), 'Combining files (Merge, Images → PDF) must be the first step.');
  assert.equal(validateChain([{ id: 'merge', options: {} }, { id: 'compress', options: {} }], (id) => id === 'merge'), null);
});

test('plainReason never leaks a stack trace', () => {
  assert.match(plainReason(new Error('This PDF needs its password.')), /needs its password/);
  assert.doesNotMatch(plainReason(new Error('TypeError: x is undefined')), /undefined/);
  assert.match(plainReason(new RangeError('Array buffer allocation failed')), /memory/);
});

async function makePdf(pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([300, 400]);
  return doc.save();
}

test('engines: rotate → page numbers → split on a real PDF (no browser)', async () => {
  const bytes = await makePdf(3);
  const r = await processFile({ name: 'real', bytes }, [
    { id: 'rotate', options: { angle: 90, filter: 'all' } },
    { id: 'page-numbers', options: { position: 'bottom-center', format: 'Page {n} of {p}' } },
    { id: 'split', options: { mode: 'each' } },
  ], { signal: new AbortController().signal }, true);
  assert.equal(r.outputs.length, 3);
  assert.deepEqual(r.outputs.map((o) => o.part), ['p1', 'p2', 'p3']);
  for (const o of r.outputs) {
    const d = await PDFDocument.load(o.bytes);
    assert.equal(d.getPageCount(), 1);
    assert.equal(d.getPage(0).getRotation().angle, 90);
    assert.equal(o.pages, 1);
  }
  assert.deepEqual(r.steps!.map((s) => s.id), ['rotate', 'page-numbers', 'split']);
  assert.deepEqual(r.steps![1]!.notes, ['added to 3 pages']);
  assert.deepEqual(r.steps![2]!.notes, ['3 files']);
});

test('per-file summary names every step and explains growth', () => {
  const title = (id: string) => ({ compress: 'Compress PDF', 'page-numbers': 'Page numbers' }[id] ?? id);
  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
  const line = summarizeSteps([
    { id: 'compress', notes: ['already optimised'], bytesIn: 1126, bytesOut: 1126 },
    { id: 'page-numbers', notes: ['added to 2 pages'], bytesIn: 1126, bytesOut: 1741 },
  ], title, kb);
  assert.equal(line, 'Compress PDF: already optimised · Page numbers: added to 2 pages · +0.6 KB from page numbers');
  const shrink = summarizeSteps([{ id: 'compress', notes: ['saved 40%'], bytesIn: 1000, bytesOut: 600 }], title, kb);
  assert.equal(shrink, 'Compress PDF: saved 40%', 'no growth note when the file got smaller');
});

test('engines: a damaged file fails with a plain reason; merge skips it', async () => {
  const bad = new TextEncoder().encode('%PDF-1.7\nthis is not really a pdf');
  await assert.rejects(processFile({ name: 'bad', bytes: bad }, [{ id: 'rotate', options: { angle: 90 } }], { signal: new AbortController().signal }, true), (e) => /damaged/.test(plainReason(e)));
  const good = await makePdf(2);
  const m = await runCombineStep([{ name: 'a', bytes: good }, { name: 'bad', bytes: bad }, { name: 'b', bytes: await makePdf(3) }], { id: 'merge', options: {} }, { name: 'merged', signal: new AbortController().signal, onProgress() {} });
  assert.equal(m.outputs[0]!.pages, 5);
  assert.deepEqual(m.failed.map((f) => f.index), [1]);
  assert.equal(looksEncrypted(good), false);
  assert.equal(looksEncrypted(new TextEncoder().encode('trailer << /Size 5 /Encrypt 4 0 R >>')), true);
});
