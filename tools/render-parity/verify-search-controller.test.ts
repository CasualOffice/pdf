// Unit: the streaming search controller (search-controller.ts) against a fake
// engine — partial results while streaming, cancel on a new query, the LRU
// cache, prefix refinement, text-index pruning (superset-safe), per-page
// snapshot identity (a page re-renders only when ITS hits change) — plus the
// byte-bounded version history (apps/web/src/versions.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SearchController, normalizeForIndex, pageCannotMatch, type SearchHit } from '../../packages/pdf-sdk/src/search-controller.ts';
import { boundVersions } from '../../apps/web/src/versions.ts';

type Prog = { page: number; results: SearchHit[] };
/** Fake engine over page texts: plain case-insensitive substring search. Tasks
 *  are driven manually (step()) so tests control the streaming. */
function fakeEngine(texts: string[]) {
  const calls: { q: string; pages: number[] }[] = [];
  const extracts: number[] = [];
  let live: { step: () => boolean; aborted: boolean } | null = null;
  const engine = {
    searchAllPages(doc: { pages: { index: number }[] }, q: string) {
      const pages = doc.pages.map((p) => p.index);
      calls.push({ q, pages });
      let progress: ((p: Prog) => void) | null = null;
      let ok: ((v: { results: SearchHit[]; total: number }) => void) | null = null;
      let err: ((e: unknown) => void) | null = null;
      const all: SearchHit[] = [];
      let i = 0;
      const t = {
        aborted: false,
        step(): boolean {
          if (t.aborted) return false;
          if (i >= pages.length) {
            ok?.({ results: all, total: all.length });
            return false;
          }
          const p = pages[i++];
          const hits: SearchHit[] = [];
          const hay = texts[p].toLowerCase();
          for (let at = hay.indexOf(q.toLowerCase()); at >= 0; at = hay.indexOf(q.toLowerCase(), at + 1)) {
            hits.push({ pageIndex: p, charIndex: at, charCount: q.length, rects: [{ origin: { x: at, y: 0 }, size: { width: q.length, height: 10 } }] });
          }
          all.push(...hits);
          progress?.({ page: p, results: hits });
          return true;
        },
      };
      live = t;
      return {
        onProgress: (cb: (p: Prog) => void) => { progress = cb; },
        wait: (o: typeof ok, e: typeof err) => { ok = o; err = e; },
        abort: (reason: unknown) => { t.aborted = true; err?.({ type: 'abort', reason }); },
      };
    },
    extractText(_doc: unknown, idx: number[]) {
      extracts.push(idx[0]);
      return { wait: (ok: (s: string) => void) => ok(texts[idx[0]]) };
    },
  };
  const run = () => { while (live?.step()); };
  const stepOnce = () => live?.step();
  return { engine, calls, extracts, run, stepOnce };
}
const docOf = (n: number) => ({ id: 'd1', pages: Array.from({ length: n }, (_, index) => ({ index })) });
const flush = () => new Promise((r) => setTimeout(r, 40)); // rAF fallback is a 16ms timeout

test('streams partial results, first hit active, then completes', async () => {
  const texts = ['alpha beta', 'nothing', 'beta beta', 'gamma'];
  const f = fakeEngine(texts);
  const c = new SearchController(f.engine, () => docOf(4));
  const activeSeen: number[] = [];
  c.onActiveChange((h) => activeSeen.push(h.pageIndex));
  c.search('beta');
  assert.equal(c.getSnapshot().status, 'searching');
  f.stepOnce(); // page 0
  await flush();
  assert.equal(c.getSnapshot().total, 1, 'partial count after the first page');
  assert.equal(c.getSnapshot().active, 0);
  assert.equal(c.getSnapshot().pagesDone, 1);
  assert.deepEqual(activeSeen, [0], 'first hit becomes active immediately');
  f.run();
  await flush();
  const s = c.getSnapshot();
  assert.equal(s.status, 'done');
  assert.equal(s.total, 3);
  assert.equal(s.pagesDone, 4);
  c.next();
  assert.equal(c.getSnapshot().active, 1);
  c.previous(); c.previous();
  assert.equal(c.getSnapshot().active, 2, 'previous wraps to the last hit');
  assert.deepEqual(c.results().map((h) => h.pageIndex), [0, 2, 2]);
});

test('a new query cancels the running one; stale progress is ignored', async () => {
  const f = fakeEngine(['aa', 'aa', 'bb']);
  const c = new SearchController(f.engine, () => docOf(3));
  c.search('aa');
  f.stepOnce();
  c.search('bb');
  f.run();
  await flush();
  assert.equal(c.getSnapshot().query, 'bb');
  assert.equal(c.getSnapshot().total, 1);
  assert.deepEqual(c.results().map((h) => h.pageIndex), [2]);
});

test('completed queries are cached; extending a query only searches pages that matched', async () => {
  const f = fakeEngine(['par x', 'parity', 'zzz', 'part parity']);
  const c = new SearchController(f.engine, () => docOf(4));
  c.search('par'); f.run(); await flush();
  assert.equal(c.getSnapshot().total, 4);
  c.search('parity'); f.run(); await flush();
  assert.deepEqual(f.calls.at(-1)!.pages, [0, 1, 3], 'refinement skips pages without "par"');
  assert.equal(c.getSnapshot().total, 2);
  const before = f.calls.length;
  c.search('par');
  assert.equal(f.calls.length, before, 'cached query does not hit the engine');
  assert.equal(c.getSnapshot().status, 'done');
  assert.equal(c.getSnapshot().total, 4);
});

test('per-page snapshots keep identity unless that page changes', async () => {
  const f = fakeEngine(['beta', 'beta', 'x']);
  const c = new SearchController(f.engine, () => docOf(3));
  c.search('beta');
  f.stepOnce(); await flush();
  const p0 = c.getPage(0);
  const p2 = c.getPage(2);
  f.run(); await flush();
  assert.equal(c.getPage(0), p0, 'page 0 untouched by page-1 results');
  assert.equal(c.getPage(2), p2, 'empty page stays the shared empty snapshot');
  assert.equal(c.getPage(0).activeOnPage, 0);
  c.next();
  assert.notEqual(c.getPage(0), p0, 'active moved off page 0 → new snapshot');
  assert.equal(c.getPage(1).activeOnPage, 0);
  c.clear();
  assert.equal(c.getPage(0).hits.length, 0, 'clear drops highlights');
});

test('text index prunes pages that cannot match (and only those)', async () => {
  const texts = ['Section 1 lorem', 'Section 2 lorem', 'Section 25 co-\noperate', 'ﬁnal Section'];
  const f = fakeEngine(texts);
  const c = new SearchController(f.engine, () => docOf(4));
  c.search('lorem'); f.run(); await flush();
  c.prepareIndex();
  await new Promise((r) => setTimeout(r, 400)); // idle → index build
  assert.equal(c.indexedPages(), 4);
  c.search('Section 25'); f.run(); await flush();
  assert.deepEqual(f.calls.at(-1)!.pages, [2, 3], 'only page 2 (and the ligature page, never pruned)');
  c.search('cooperate'); f.run(); await flush();
  assert.ok(f.calls.at(-1)!.pages.includes(2), 'hyphen/line-break split word is kept as a candidate');
});

test('pruning test is a superset check', () => {
  assert.equal(normalizeForIndex(' A-b­c\nD '), 'abcd');
  assert.equal(pageCannotMatch(normalizeForIndex('Hello World'), false, 'hello  world'), false);
  assert.equal(pageCannotMatch(normalizeForIndex('Hello World'), false, 'planet'), true);
  assert.equal(pageCannotMatch(normalizeForIndex('ﬁsh'), true, 'fish'), false, 'ligature pages never pruned');
  assert.equal(pageCannotMatch(normalizeForIndex('Ünïcode'), false, 'ünï'), false, 'non-ASCII queries never prune');
});

test('version history is bounded by count and by bytes (newest always kept)', () => {
  const size = new Map([['a', 100], ['b', 100], ['c', 100], ['r', 50], ['big', 1000]]);
  const sizeOf = (u: string) => size.get(u) ?? 0;
  let stack = ['a', 'b', 'c'];
  assert.deepEqual(boundVersions(stack, ['r'], sizeOf, 20, 300), ['a'], 'undo + redo over 300 bytes → drop oldest');
  assert.deepEqual(stack, ['b', 'c']);
  stack = ['a', 'b', 'c'];
  assert.deepEqual(boundVersions(stack, [], sizeOf, 2, 1e9), ['a'], 'count bound still applies');
  stack = ['a', 'big'];
  assert.deepEqual(boundVersions(stack, [], sizeOf, 20, 500), ['a']);
  assert.deepEqual(stack, ['big'], 'a single oversized newest version is kept');
});
