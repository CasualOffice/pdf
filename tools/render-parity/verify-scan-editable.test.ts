// Unit tests for scan → editable PDF: word splitting, style estimation
// (packages/pdf-sdk/src/ocr/editable-core.ts), page normalisation + layout
// analysis (layout-core.ts) and the CTC character positions (engine.ts).
// Run: node --experimental-transform-types --test tools/render-parity/verify-scan-editable.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boldFlags, columnInk, estimateSlant, fitHorizontal, inkExtent, ruleMask, splitWords, tjAdjust, wordTokens } from '../../packages/pdf-sdk/src/ocr/editable-core.ts';
import {
  blocksFromColumn, components, detectAlign, estimateSkew, findRules, findTables, joinLines, joinTokens, markerOf, mergeRowItems,
  orderByPageNumbers, outputPageSize, pageNumberOf, rotate90, spreadSplit, wrapWords, xyCut, type LLine,
} from '../../packages/pdf-sdk/src/ocr/layout-core.ts';
import { ctcDecode } from '../../packages/pdf-sdk/src/ocr/engine.ts';

// ── Words ─────────────────────────────────────────────────────────────────

test('wordTokens: code-point indices of the words', () => {
  assert.deepEqual(wordTokens('ab  cd e'), [{ text: 'ab', s: 0, e: 2 }, { text: 'cd', s: 4, e: 6 }, { text: 'e', s: 7, e: 8 }]);
  assert.deepEqual(wordTokens(''), []);
});

test('ctcDecode: per-character time steps line up with the text', () => {
  const chars = ['', 'a', 'b', ' '];
  // a a _ space _ b b  → "a b"
  const rows = [[0, 1, 0, 0], [0, 1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 1], [1, 0, 0, 0], [0, 0, 0.9, 0], [0, 0, 0.8, 0]];
  const r = ctcDecode(new Float32Array(rows.flat()), rows.length, 4, chars);
  assert.equal(r.text, 'a b');
  assert.deepEqual(r.chars.map((c) => [c.c, c.t0, c.t1]), [['a', 0, 1], [' ', 3, 3], ['b', 5, 6]]);
  assert.ok(Math.abs(r.chars[2].p - 0.9) < 1e-6);
});

test('splitWords: boundaries snap to the real ink gap; words tighten to their ink', () => {
  // Line at x=100..400: "ab cd". Ink: ab = 100..180, cd = 240..400 (gap 180..240).
  const cols = new Array(320).fill(0);
  for (let x = 100; x < 180; x++) cols[x - 90] = 5;
  for (let x = 240; x < 400; x++) cols[x - 90] = 5;
  // CTC character centres a bit off (the recogniser's alignment is coarse).
  const line = { text: 'ab cd', score: 0.9, x: 95, w: 310, chars: [
    { c: 'a', x0: 110, x1: 130, p: 0.99 }, { c: 'b', x0: 150, x1: 170, p: 0.95 },
    { c: ' ', x0: 195, x1: 205, p: 0.9 },
    { c: 'c', x0: 260, x1: 280, p: 0.6 }, { c: 'd', x0: 350, x1: 370, p: 0.5 },
  ] };
  const w = splitWords(line, cols, 90);
  assert.equal(w.length, 2);
  assert.deepEqual([w[0].text, w[0].x0, w[0].x1], ['ab', 100, 180]);
  assert.deepEqual([w[1].text, w[1].x0, w[1].x1], ['cd', 240, 400]);
  assert.ok(Math.abs(w[0].score - 0.97) < 1e-6 && Math.abs(w[1].score - 0.55) < 1e-6, 'word score = its characters’ mean');
});

test('splitWords: without CTC positions, splits by character share + ink gaps', () => {
  const cols = new Array(300).fill(0);
  for (let x = 0; x < 120; x++) cols[x] = 3; // "hello"
  for (let x = 160; x < 300; x++) cols[x] = 3; // "world"
  const w = splitWords({ text: 'hello world', score: 0.8, x: 0, w: 300 }, cols, 0);
  assert.deepEqual(w.map((x) => [x.text, x.x0, x.x1]), [['hello', 0, 120], ['world', 160, 300]]);
  assert.equal(w[1].score, 0.8);
});

// ── Style ─────────────────────────────────────────────────────────────────

const strokes = (W: number, H: number, shear: number) => {
  const m = new Uint8Array(W * H);
  for (let k = 0; k < 8; k++) for (let y = 2; y < H - 2; y++) for (let t = 0; t < 3; t++) {
    const x = Math.round(10 + k * 14 + t + shear * (H - 1 - y));
    if (x >= 0 && x < W) m[y * W + x] = 1;
  }
  return m;
};

test('estimateSlant: upright strokes are not italic, slanted strokes are', () => {
  assert.equal(estimateSlant(strokes(160, 40, 0), 160, 40).italic, false);
  const it = estimateSlant(strokes(160, 40, 0.25), 160, 40);
  assert.equal(it.italic, true);
  assert.ok(Math.abs(it.shear - 0.25) < 0.05, `shear ${it.shear}`);
});

test('boldFlags: heavier than the page’s body text → bold; small text unmeasured', () => {
  const ratios = [0.09, 0.095, 0.1, 0.13, 0.15, 0.2];
  const sizes = [30, 30, 30, 40, 40, 10];
  assert.deepEqual(boldFlags(ratios, sizes), [false, false, false, true, true, false]);
});

test('inkExtent: the line’s own ink, without neighbours or a rule row', () => {
  const W = 50, H = 30;
  const m = new Uint8Array(W * H);
  for (let x = 5; x < 20; x++) for (let y = 10; y < 20; y++) m[y * W + x] = 1; // glyphs
  for (let x = 0; x < 50; x++) m[22 * W + x] = 1; // a rule through the box
  for (let x = 30; x < 35; x++) for (let y = 0; y < 3; y++) m[y * W + x] = 1; // neighbour's descender (outside the rect)
  assert.deepEqual(inkExtent(m, W, H, 0, 5, 50, 25), { x0: 5, y0: 10, x1: 20, y1: 20 });
});

test('inkExtent: a neighbour line’s descender tips inside the box are not counted', () => {
  const W = 60, H = 40;
  const m = new Uint8Array(W * H);
  for (const x of [8, 30]) for (let y = 0; y < 4; y++) m[y * W + x] = 1; // tips of the line above
  for (let x = 5; x < 50; x++) for (let y = 12; y < 26; y++) if (x % 3) m[y * W + x] = 1; // this line's glyphs
  assert.deepEqual(inkExtent(m, W, H, 0, 0, 60, 40), { x0: 5, y0: 12, x1: 50, y1: 26 });
});

test('ruleMask: a table rule is protected, glyphs are not', () => {
  const W = 200, H = 30;
  const m = new Uint8Array(W * H);
  for (let x = 0; x < W; x++) m[25 * W + x] = 1;
  for (let x = 20; x < 30; x++) for (let y = 5; y < 20; y++) m[y * W + x] = 1;
  const r = ruleMask(m, W, H, 60, 0);
  assert.equal(r[25 * W + 100], 1);
  assert.equal(r[10 * W + 25], 0);
});

test('fitHorizontal / tjAdjust', () => {
  assert.equal(fitHorizontal(110, 100), 110.00000000000001);
  assert.equal(fitHorizontal(1000, 100), 200);
  assert.equal(fitHorizontal(0, 100), 100);
  // Move 5 pt right at 10 pt, 100 %: n = −500.
  assert.equal(tjAdjust(5, 10, 100), -500);
  assert.equal(tjAdjust(-2, 10, 50), 400);
});

test('columnInk counts ink per column in a row band', () => {
  const m = new Uint8Array([1, 0, 1, 1, 1, 0]); // 3×2
  assert.deepEqual(Array.from(columnInk(m, 3, 2)), [2, 1, 1]);
  assert.deepEqual(Array.from(columnInk(m, 3, 2, 1, 2)), [1, 1, 0]);
});

// ── Normalisation ─────────────────────────────────────────────────────────

test('estimateSkew: finds the tilt of text lines', () => {
  const W = 600, H = 400;
  for (const deg of [0, 2, -3.5]) {
    const m = new Uint8Array(W * H);
    const t = Math.tan((deg * Math.PI) / 180);
    for (let row = 0; row < 8; row++) for (let x = 50; x < 550; x++) {
      if (x % 9 > 6) continue; // gaps between "letters"
      for (let k = 0; k < 6; k++) {
        const y = Math.round(40 + row * 40 + k + (x - 300) * t);
        if (y >= 0 && y < H) m[y * W + x] = 1;
      }
    }
    const est = estimateSkew(m, W, H);
    assert.ok(Math.abs(est - deg) <= 0.3, `skew ${deg} → ${est}`);
  }
});

test('rotate90: quarter turns are lossless and compose', () => {
  const src = new Uint8ClampedArray([1, 0, 0, 255, 2, 0, 0, 255, 3, 0, 0, 255, 4, 0, 0, 255, 5, 0, 0, 255, 6, 0, 0, 255]); // 3×2
  const r = rotate90(src, 3, 2, 90);
  assert.deepEqual([r.width, r.height], [2, 3]);
  assert.deepEqual([r.data[0], r.data[4]], [4, 1]); // first row of the result = first column, bottom-up
  const back = rotate90(rotate90(r.data, r.width, r.height, 180).data, 2, 3, 90);
  assert.deepEqual(Array.from(back.data), Array.from(src));
});

test('spreadSplit: a landscape two-page spread splits at its gutter', () => {
  const L = (x0: number, y0: number, x1: number) => ({ x0, y0, x1, y1: y0 + 20 });
  const spread = [L(50, 100, 450), L(50, 140, 430), L(550, 100, 950), L(560, 140, 940)];
  assert.equal(spreadSplit(spread, 1000, 700), 500);
  assert.equal(spreadSplit([...spread, L(300, 200, 700)], 1000, 700), null, 'text crossing the middle → not a spread');
  assert.equal(spreadSplit(spread, 700, 1000), null, 'portrait → not a spread');
});

test('pageNumberOf / orderByPageNumbers', () => {
  const H = 1000;
  assert.equal(pageNumberOf([{ text: 'Page 3 of 9', x0: 0, x1: 100, y0: 950, y1: 970 }], H), 3);
  assert.equal(pageNumberOf([{ text: '- 12 -', x0: 0, x1: 100, y0: 950, y1: 970 }], H), 12);
  assert.equal(pageNumberOf([{ text: '12 apples', x0: 0, x1: 100, y0: 950, y1: 970 }], H), null);
  assert.equal(pageNumberOf([{ text: '7', x0: 0, x1: 100, y0: 500, y1: 520 }], H), null, 'mid-page numbers are content');
  assert.deepEqual(orderByPageNumbers([1, 3, 2]), [0, 2, 1]);
  assert.deepEqual(orderByPageNumbers([1, null, 2]), [0, 1, 2], 'one unnumbered page → keep the given order');
  assert.deepEqual(orderByPageNumbers([2, 2]), [0, 1]);
});

test('outputPageSize: A4 / Letter / landscape / custom', () => {
  assert.equal(outputPageSize(1240 / 1754).name, 'A4');
  assert.equal(outputPageSize(8.5 / 11).name, 'Letter');
  assert.equal(outputPageSize(1754 / 1240).name, 'A4 landscape');
  const c = outputPageSize(0.5);
  assert.equal(c.name, 'Custom');
  assert.ok(Math.abs(c.width / c.height - 0.5) < 1e-6);
});

// ── Layout ────────────────────────────────────────────────────────────────

test('findRules + findTables: crossing rules become a grid; a lone rule doesn’t', () => {
  const W = 400, H = 300;
  const m = new Uint8Array(W * H);
  const hl = (y: number, x0: number, x1: number) => { for (let x = x0; x < x1; x++) for (let t = 0; t < 2; t++) m[(y + t) * W + x] = 1; };
  const vl = (x: number, y0: number, y1: number) => { for (let y = y0; y < y1; y++) for (let t = 0; t < 2; t++) m[y * W + x + t] = 1; };
  for (const y of [50, 100, 150]) hl(y, 40, 342);
  for (const x of [40, 140, 340]) vl(x, 50, 152);
  hl(250, 40, 300); // a separator
  const segs = findRules(m, W, H, 60, 40);
  const tables = findTables(segs, 4);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].grid.ys.map(Math.round), [51, 101, 151]);
  assert.deepEqual(tables[0].grid.xs.map(Math.round), [41, 141, 341]);
  assert.ok(segs.some((s) => s.dir === 'h' && s.y0 >= 249 && !tables[0].used.includes(s)), 'the separator stays a rule');
});

test('components: 8-connected blobs', () => {
  const W = 10, H = 5;
  const m = new Uint8Array(W * H);
  m[0] = m[11] = 1; // diagonal → one component
  m[8] = m[9] = 1;
  const c = components(m, W, H);
  assert.equal(c.length, 2);
  assert.deepEqual([c[0].x0, c[0].y0, c[0].x1, c[0].y1, c[0].pixels], [0, 0, 2, 2, 2]);
});

test('mergeRowItems: a bullet and its text on one baseline merge; columns don’t', () => {
  const items = [
    { x0: 10, x1: 20, y0: 100, y1: 130, t: '•' },
    { x0: 40, x1: 300, y0: 98, y1: 132, t: 'Item text' },
    { x0: 500, x1: 800, y0: 100, y1: 130, t: 'Other column' },
  ];
  const out = mergeRowItems(items, 1.2, (a, b) => ({ x0: a.x0, x1: b.x1, y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1), t: `${a.t} ${b.t}` }));
  assert.deepEqual(out.map((o) => o.t), ['• Item text', 'Other column']);
});

test('markerOf: bullets and numbering, not hyphenated words', () => {
  assert.deepEqual(markerOf('• Delivery times'), { marker: '•', rest: 'Delivery times' });
  assert.deepEqual(markerOf('- dash item'), { marker: '•', rest: 'dash item' });
  assert.deepEqual(markerOf('2. Second step'), { marker: '2.', rest: 'Second step' });
  assert.deepEqual(markerOf('a) first'), { marker: 'a)', rest: 'first' });
  assert.equal(markerOf('well-known fact'), null);
  assert.equal(markerOf('2024 was a year'), null);
});

test('joinLines / joinTokens: soft wraps joined, line-end hyphens removed', () => {
  assert.equal(joinLines(['more than four hun-', 'dred customers', 'and Jean-', 'Paul']), 'more than four hundred customers and Jean- Paul');
  const t = joinTokens([{ words: [{ text: 'four', score: 0.9 }, { text: 'hun-', score: 0.95 }] }, { words: [{ text: 'dred', score: 0.7 }, { text: 'x', score: 1 }] }]);
  assert.deepEqual(t, [{ text: 'four', score: 0.9 }, { text: 'hundred', score: 0.7 }, { text: 'x', score: 1 }]);
});

test('xyCut: two columns under a full-width heading read column by column', () => {
  const b = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1 });
  const boxes = [
    b(100, 50, 900, 90), // heading
    b(100, 150, 450, 180), b(600, 150, 900, 180),
    b(100, 200, 440, 230), b(600, 200, 880, 230),
    b(100, 250, 430, 280), b(600, 250, 890, 280),
    b(100, 400, 900, 430), // full-width paragraph after
  ];
  assert.deepEqual(xyCut(boxes, 45, 27), [0, 1, 3, 5, 2, 4, 6, 7]);
});

const line = (text: string, x0: number, y0: number, x1: number, size = 30, extra: Partial<LLine> = {}): LLine => ({
  text, x0, y0, x1, y1: y0 + size * 1.2, size, base: y0 + size, bold: false, italic: false, serif: false, color: [0, 0, 0],
  score: 0.95, words: text.split(' ').map((t, i, a) => ({ text: t, score: 0.95, x0: x0 + ((x1 - x0) * i) / a.length, x1: x0 + ((x1 - x0) * (i + 1)) / a.length, y0, y1: y0 + size * 1.2 })),
  ...extra,
});

test('blocksFromColumn: heading, reflowed paragraph, list items, footer', () => {
  const col = { x0: 100, y0: 0, x1: 1100, y1: 1700 };
  const lines = [
    line('Quarterly Report', 100, 100, 600, 56, { bold: true }),
    line('Our teams visited twelve offices during the', 100, 220, 1095),
    line('spring and collected feedback from four hun-', 100, 268, 1098),
    line('dred customers.', 100, 316, 400),
    line('• Delivery improved', 110, 420, 600),
    line('• Tickets fell', 110, 476, 500),
    line('Page 1 of 3', 550, 1640, 700, 26),
  ];
  const blocks = blocksFromColumn(lines, col, 30, 1754);
  assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'paragraph', 'list-item', 'list-item', 'footer']);
  assert.equal(blocks[0].level, 1);
  assert.equal(blocks[1].text, 'Our teams visited twelve offices during the spring and collected feedback from four hundred customers.');
  assert.equal(blocks[2].marker, '•');
  assert.equal(blocks[2].text, 'Delivery improved');
  assert.equal(blocks[1].align, 'justify');
});

test('detectAlign: centred / right / left', () => {
  const col = { x0: 0, y0: 0, x1: 1000, y1: 100 };
  assert.equal(detectAlign([{ x0: 400, x1: 600, y0: 0, y1: 20 }], col, 10), 'center');
  assert.equal(detectAlign([{ x0: 700, x1: 998, y0: 0, y1: 20 }], col, 10), 'right');
  assert.equal(detectAlign([{ x0: 0, x1: 500, y0: 0, y1: 20 }], col, 10), 'left');
  assert.equal(detectAlign([{ x0: 0, x1: 800, y0: 0, y1: 20 }, { x0: 0, x1: 600, y0: 30, y1: 50 }], col, 10), 'left');
});

test('wrapWords: greedy breaking at the measured width, first-line indent', () => {
  const m = (s: string) => s.length * 10;
  assert.deepEqual(wrapWords('aa bb cc dd'.split(' '), m, 55), [['aa', 'bb'], ['cc', 'dd']]);
  assert.deepEqual(wrapWords('aa bb cc dd'.split(' '), m, 55, 30), [['aa'], ['bb', 'cc'], ['dd']]);
  assert.deepEqual(wrapWords(['averyveryverylongword', 'x'], m, 50), [['averyveryverylongword'], ['x']]);
});
