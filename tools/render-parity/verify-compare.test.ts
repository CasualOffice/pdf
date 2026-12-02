// Unit tests for Compare PDFs (packages/pdf-sdk/src/tools/compare.ts): the Myers
// word diff, change grouping + page anchoring, and the pixel overlay.
// Run: node --experimental-transform-types --test tools/render-parity/verify-compare.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareTexts, diffSequences, pixelDiff, tokenize, type DiffRun } from '../../packages/pdf-sdk/src/tools/compare.ts';

/** Apply a diff to `a` and check it reproduces `b` (the core correctness property). */
function applies<T>(a: T[], b: T[], runs: DiffRun[]) {
  const out: T[] = [];
  let ai = 0;
  let bi = 0;
  for (const r of runs) {
    assert.equal(r.a[0], ai, 'runs are contiguous in a');
    assert.equal(r.b[0], bi, 'runs are contiguous in b');
    if (r.op === 'equal') {
      assert.deepEqual(a.slice(r.a[0], r.a[1]), b.slice(r.b[0], r.b[1]));
      out.push(...a.slice(r.a[0], r.a[1]));
    } else if (r.op === 'insert') {
      assert.equal(r.a[0], r.a[1]);
      out.push(...b.slice(r.b[0], r.b[1]));
    } else {
      assert.equal(r.b[0], r.b[1]);
    }
    ai = r.a[1];
    bi = r.b[1];
  }
  assert.equal(ai, a.length);
  assert.equal(bi, b.length);
  assert.deepEqual(out, b);
}
const edits = (runs: DiffRun[]) => runs.filter((r) => r.op !== 'equal').reduce((n, r) => n + (r.a[1] - r.a[0]) + (r.b[1] - r.b[0]), 0);

test('diffSequences: identical, empty, and one-sided inputs', () => {
  assert.deepEqual(diffSequences([1, 2, 3], [1, 2, 3]), [{ op: 'equal', a: [0, 3], b: [0, 3] }]);
  assert.deepEqual(diffSequences([], []), []);
  assert.deepEqual(diffSequences([], [1, 2]), [{ op: 'insert', a: [0, 0], b: [0, 2] }]);
  assert.deepEqual(diffSequences([1, 2], []), [{ op: 'delete', a: [0, 2], b: [0, 0] }]);
});

test('diffSequences: minimal edit script (classic ABCABBA / CBABAC = 5 edits)', () => {
  const a = [...'ABCABBA'];
  const b = [...'CBABAC'];
  const runs = diffSequences(a, b)!;
  applies(a, b, runs);
  assert.equal(edits(runs), 5);
});

test('diffSequences: randomized round-trips', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 300; i++) {
    const a = Array.from({ length: Math.floor(rnd() * 30) }, () => Math.floor(rnd() * 5));
    const b = Array.from({ length: Math.floor(rnd() * 30) }, () => Math.floor(rnd() * 5));
    applies(a, b, diffSequences(a, b)!);
  }
});

test('diffSequences: returns null past the edit budget', () => {
  const a = Array.from({ length: 100 }, (_, i) => i);
  const b = Array.from({ length: 100 }, (_, i) => i + 1000);
  assert.equal(diffSequences(a, b, 10), null);
  applies(a, b, diffSequences(a, b, 500)!);
});

test('tokenize: NFKC folds ligatures; whitespace and empty pages', () => {
  assert.deepEqual(tokenize(['ﬁne  day\r\nok', '', 'x']).map((t) => [t.text, t.page]), [['fine', 0], ['day', 0], ['ok', 0], ['x', 2]]);
});

test('compareTexts: one changed word → exactly one "changed" entry with context', () => {
  const r = compareTexts(['The quick brown fox jumps over the lazy dog'], ['The quick red fox jumps over the lazy dog']);
  assert.equal(r.changes.length, 1);
  const c = r.changes[0];
  assert.equal(c.kind, 'changed');
  assert.equal(c.removed, 'brown');
  assert.equal(c.added, 'red');
  assert.equal(c.pageA, 0);
  assert.equal(c.pageB, 0);
  assert.equal(c.before, 'The quick');
  assert.equal(c.after, 'fox jumps over the lazy dog');
  const ops = r.pages[0].map((s) => `${s.op}:${s.text}`);
  assert.deepEqual(ops, ['equal:The quick', 'delete:brown', 'insert:red', 'equal:fox jumps over the lazy dog']);
});

test('compareTexts: identical documents → no changes', () => {
  const r = compareTexts(['a b c', 'd e'], ['a  b\nc', 'd e']);
  assert.equal(r.changes.length, 0);
  assert.equal(r.pageByPage, false);
});

test('compareTexts: an inserted page does not mark later pages as changed', () => {
  const A = ['alpha one two', 'gamma five six'];
  const B = ['alpha one two', 'beta three four', 'gamma five six'];
  const r = compareTexts(A, B);
  assert.equal(r.changes.length, 1);
  assert.equal(r.changes[0].kind, 'added');
  assert.equal(r.changes[0].added, 'beta three four');
  assert.equal(r.changes[0].pageB, 1);
  assert.equal(r.pageCountA, 2);
  assert.equal(r.pageCountB, 3);
  assert.ok(r.pages[2].every((s) => s.op === 'equal'), 'page 3 (was page 2) is unchanged');
});

test('compareTexts: removed trailing page anchors to the last new page', () => {
  const r = compareTexts(['one two', 'three four'], ['one two']);
  assert.equal(r.changes.length, 1);
  assert.equal(r.changes[0].kind, 'removed');
  assert.equal(r.changes[0].removed, 'three four');
  assert.equal(r.changes[0].pageA, 1);
  assert.equal(r.changes[0].pageB, 0);
});

test('compareTexts: falls back to page-by-page when too different', () => {
  const words = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`).join(' ');
  const r = compareTexts([words(40, 'a'), 'same text here'], [words(40, 'b'), 'same text here'], { maxEdits: 20 });
  assert.equal(r.pageByPage, true);
  assert.ok(r.changes.length >= 1);
  assert.ok(r.changes.every((c) => c.pageB === 0), 'only page 1 changed');
});

const solid = (w: number, h: number, v: number): { width: number; height: number; data: Uint8ClampedArray } => {
  const data = new Uint8ClampedArray(w * h * 4).fill(v);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width: w, height: h, data };
};

test('pixelDiff: identical pages → nothing changed', () => {
  const a = solid(40, 40, 255);
  const r = pixelDiff(a, a);
  assert.equal(r.changedPixels, 0);
  assert.equal(r.regions.length, 0);
});

test('pixelDiff: added ink is green, removed ink is red, one region each', () => {
  const a = solid(100, 100, 255);
  const b = solid(100, 100, 255);
  const ink = (r: typeof a, x0: number, y0: number) => {
    for (let y = y0; y < y0 + 10; y++) for (let x = x0; x < x0 + 10; x++) { const i = (y * 100 + x) * 4; r.data[i] = r.data[i + 1] = r.data[i + 2] = 0; }
  };
  ink(b, 5, 5); // only in the new version → added
  ink(a, 70, 70); // only in the original → removed
  const r = pixelDiff(a, b);
  assert.equal(r.changedPixels, 200);
  const px = (x: number, y: number) => Array.from(r.data.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 3));
  assert.deepEqual(px(8, 8), [22, 163, 74]);
  assert.deepEqual(px(75, 75), [220, 38, 38]);
  assert.equal(r.regions.length, 2);
  assert.ok(r.regions[0].x < 0.1 && r.regions[0].y < 0.1);
  assert.ok(r.regions[1].x >= 0.55 && r.regions[1].y >= 0.55 && r.regions[1].x + r.regions[1].w <= 0.85);
});

test('pixelDiff: different heights — the extra area counts as changed', () => {
  const a = solid(10, 10, 0); // black
  const b = solid(10, 20, 0);
  const r = pixelDiff(a, b);
  assert.equal(r.height, 20);
  assert.equal(r.changedPixels, 100, 'bottom half exists only in the new version');
});
