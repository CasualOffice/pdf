// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit tests for the Edit-text run grouping (textedit-grouping.ts): visually
// separate things on one baseline (column gaps, table cells, a right-aligned
// page number, a symbol bullet, a font-size jump) become SEPARATE runs, while
// normal and justified word spacing stays ONE run.
//
//   node --experimental-transform-types --test tools/render-parity/verify-textedit-grouping.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupTextRuns,
  isSymbolText,
  clusterLines,
  type TextObjGeom,
} from '../../packages/pdf-sdk/src/textedit-grouping.ts';

let nextIndex = 0;
/** One object on baseline `y`: text at x with an approximate Helvetica width (0.5 em/char). */
function obj(text: string, x: number, y: number, size = 12, fontName = 'Helvetica', width?: number): TextObjGeom {
  const w = width ?? text.length * size * 0.5;
  return { index: nextIndex++, text, left: x, right: x + w, bottom: y - size * 0.2, top: y + size * 0.75, baseline: y, fontSize: size, fontName };
}
/** Lay words out on one line with a fixed gap (in em) between them. */
function words(ws: string[], x: number, y: number, gapEm: number, size = 12): TextObjGeom[] {
  const out: TextObjGeom[] = [];
  let cx = x;
  for (const w of ws) {
    const o = obj(w, cx, y, size);
    out.push(o);
    cx = o.right + gapEm * size;
  }
  return out;
}
const texts = (objs: TextObjGeom[]) => groupTextRuns(objs).map((g) => g.text);

test('two phrases separated by a big gap → two runs', () => {
  assert.deepEqual(texts([obj('Section 2', 72, 700), obj('Page 4', 400, 700)]), ['Section 2', 'Page 4']);
});

test('per-word objects: normal word spacing stays one run; a tab-sized gap splits', () => {
  const line = [...words(['Section', '2'], 72, 700, 0.28), ...words(['Page', '4'], 420, 700, 0.28)];
  assert.deepEqual(texts(line), ['Section 2', 'Page 4']);
});

test('3-column table row → three runs', () => {
  assert.deepEqual(texts([obj('Widget', 72, 600), obj('Qty 3', 250, 600), obj('$40.00', 450, 600)]), ['Widget', 'Qty 3', '$40.00']);
});

test('table row of per-word cells: cell gaps split even with narrow word gaps', () => {
  const row = [
    ...words(['Blue', 'widget'], 72, 600, 0.28),
    ...words(['three', 'units'], 250, 600, 0.28),
    ...words(['forty', 'dollars'], 430, 600, 0.28),
  ];
  assert.deepEqual(texts(row), ['Blue widget', 'three units', 'forty dollars']);
});

test('heading + right-aligned page number of a different size on the same baseline → two runs', () => {
  assert.deepEqual(texts([obj('Introduction', 72, 760, 18), obj('4', 530, 760, 10)]), ['Introduction', '4']);
});

test('font-size jump splits even when the gap is a normal word gap', () => {
  const big = obj('Chapter', 72, 500, 24);
  const small = obj('one', big.right + 4, 500, 10);
  assert.deepEqual(texts([big, small]), ['Chapter', 'one']);
});

test('justified paragraph line (uniformly enlarged word gaps) stays ONE run', () => {
  // Every word gap stretched to 0.9 em — beyond PDF.js's 0.6 em in-flow space,
  // but uniform across the line, so it is justification, not a column break.
  const line = words(['The', 'quick', 'brown', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog'], 72, 400, 0.9);
  assert.deepEqual(texts(line), ['The quick brown fox jumps over the lazy dog']);
});

test('justified line made of per-GLYPH objects stays one run', () => {
  const objsOut: TextObjGeom[] = [];
  let x = 72;
  for (const w of ['Lorem', 'ipsum', 'dolor', 'sit', 'amet']) {
    for (const ch of w) {
      const o = obj(ch, x, 300, 12, 'Times', 6);
      objsOut.push(o);
      x = o.right + 0.2; // tight letter spacing
    }
    x += 0.85 * 12; // stretched word gap
  }
  assert.deepEqual(texts(objsOut), ['Lorem ipsum dolor sit amet']);
});

test('a single outlier gap in an otherwise normal per-word line splits', () => {
  const line = [...words(['Name:', 'Jane', 'Q.', 'Doe'], 72, 200, 0.28), ...words(['Date:', '2026-12-02'], 340, 200, 0.28)];
  assert.deepEqual(texts(line), ['Name: Jane Q. Doe', 'Date: 2026-12-02']);
});

test('symbol-font bullet is its own, non-editable run; the item text is separate', () => {
  const bullet = obj('●', 72, 650, 10, 'ZapfDingbats', 8);
  const item = obj('First item', 90, 650, 12);
  const groups = groupTextRuns([item, bullet]);
  assert.deepEqual(groups.map((g) => [g.text, g.symbol]), [['●', true], ['First item', false]]);
});

test('a bullet glyph directly next to text (no gap) still splits off', () => {
  const bullet = obj('•', 72, 650, 12, 'Helvetica', 4);
  const item = obj('Item', 77, 650, 12);
  assert.deepEqual(groupTextRuns([bullet, item]).map((g) => [g.text, g.symbol]), [['•', true], ['Item', false]]);
});

test('emoji / private-use / icon-font glyphs are symbols; ordinary text is not', () => {
  assert.equal(isSymbolText('\u{1F600}'), true);
  assert.equal(isSymbolText(''), true); // Wingdings/Symbol bullet mapped to PUA
  assert.equal(isSymbolText('✓'), true);
  assert.equal(isSymbolText('a', 'ABCDEF+Wingdings-Regular'), true);
  assert.equal(isSymbolText('home', 'MaterialIcons-Regular'), true);
  assert.equal(isSymbolText('Hello'), false);
  assert.equal(isSymbolText('Café — €5'), false); // dash/euro/accents are text
  assert.equal(isSymbolText('नमस्ते'), false); // Devanagari is text
  assert.equal(isSymbolText('   '), false);
});

test('consecutive icons each become their own run', () => {
  const g = groupTextRuns([obj('', 72, 100, 12, 'FontAwesome', 12), obj('', 86, 100, 12, 'FontAwesome', 12)]);
  assert.equal(g.length, 2);
  assert.ok(g.every((x) => x.symbol));
});

test('lines cluster by baseline, not by box bottom (descenders do not split a line)', () => {
  const a = obj('Typography', 72, 500, 18); // has descenders
  const b = { ...obj('works', a.right + 5, 500, 18), bottom: 500 - 18 * 0.02 }; // no descenders → higher box bottom
  const lines = clusterLines([a, b]);
  assert.equal(lines.length, 1);
  assert.deepEqual(texts([a, b]), ['Typography works']);
});

test('separate lines never merge, and reading order is top→bottom, left→right', () => {
  assert.deepEqual(texts([obj('second', 72, 680), obj('first', 72, 700), obj('right', 400, 700)]), ['first', 'right', 'second']);
});

test('adjacent objects with no gap join without a space; word gaps get one space', () => {
  const a = obj('Hel', 72, 100);
  const b = obj('lo', a.right, 100);
  const c = obj('world', b.right + 3.3, 100);
  assert.deepEqual(texts([a, b, c]), ['Hello world']);
});

test('whitespace-only objects are dropped', () => {
  assert.deepEqual(texts([obj('   ', 72, 100), obj('x', 300, 100)]), ['x']);
});
