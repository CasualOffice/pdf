// Unit tests: styled spans (textedit-spans.ts) and the scanned-line eraser
// (scan-erase.ts). Pure — no PDFium / DOM.
//   node --experimental-transform-types --test tools/render-parity/verify-textedit-spans.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSpans, diffSpans, normalizeSpans, toEditSpans, styleKey, type SpanStyle } from '../../packages/pdf-sdk/src/textedit-spans.ts';
import { joinPieces, groupTextRuns, type TextObjGeom } from '../../packages/pdf-sdk/src/textedit-grouping.ts';
import { eraseText } from '../../packages/pdf-sdk/src/scan-erase.ts';

const st = (over: Partial<SpanStyle> = {}): SpanStyle => ({ fontBaseName: 'Helvetica', fontFamily: 'sans-serif', fontWeight: 400, fontItalic: false, fontSizePt: 16, color: 'rgb(0, 0, 0)', ...over });
const R = st();
const B = st({ fontBaseName: 'Helvetica-Bold', fontWeight: 700 });
const I = st({ fontBaseName: 'Helvetica-Oblique', fontItalic: true, color: 'rgb(191, 26, 26)' });

test('buildSpans merges same-style objects and keeps style changes as span breaks', () => {
  const spans = buildSpans([
    { index: 0, piece: 'Total: ', left: 72, right: 113, style: R, subsetted: false },
    { index: 1, piece: '1,280.00 ', left: 113, right: 170, style: B, subsetted: false },
    { index: 2, piece: 'EUR ', left: 170, right: 200, style: B, subsetted: false },
    { index: 3, piece: ' due ', left: 205, right: 240, style: R, subsetted: false },
    { index: 4, piece: 'now ', left: 240, right: 270, style: I, subsetted: false },
  ]);
  assert.deepEqual(spans.map((s) => s.text), ['Total: ', '1,280.00 EUR', ' due ', 'now']); // the real leading space wins over a generated trailing one
  assert.deepEqual(spans[1].indices, [1, 2]);
  assert.equal(spans[1].left, 113);
});

test('diffSpans: an edit inside the bold span touches only that span', () => {
  const orig = [{ text: 'Total: ', style: R }, { text: '1,280.00 EUR ', style: B }, { text: 'due ', style: R }, { text: 'now', style: I }];
  const d = diffSpans(orig, [{ text: 'Total: ', style: R }, { text: '1,300.00 EUR ', style: B }, { text: 'due ', style: R }, { text: 'now', style: I }]);
  assert.equal(d.prefix, 1);
  assert.equal(d.suffix, 2);
  assert.deepEqual(d.oldMiddle, [1]);
  assert.deepEqual(d.newMiddle.map((s) => s.text), ['1,300.00 EUR ']);
});

test('diffSpans: bolding a word splits only the span it sits in', () => {
  const orig = [{ text: 'Paid by ', style: R }, { text: 'Contoso', style: B }, { text: ' in full', style: R }];
  const d = diffSpans(orig, [{ text: 'Paid by ', style: R }, { text: 'Contoso', style: B }, { text: ' ', style: R }, { text: 'in full', style: B }]);
  assert.equal(d.prefix, 2);
  assert.equal(d.suffix, 0);
  assert.deepEqual(d.oldMiddle, [2]);
  assert.deepEqual(d.newMiddle.map((s) => [s.text, s.style.fontWeight]), [[' ', 400], ['in full', 700]]);
});

test('normalizeSpans merges adjacent equal styles and drops empties; toEditSpans round-trips', () => {
  const n = normalizeSpans([{ text: 'a', style: R }, { text: '', style: B }, { text: 'b', style: st() }, { text: 'c', style: B }]);
  assert.deepEqual(n.map((s) => s.text), ['ab', 'c']);
  assert.notEqual(styleKey(R), styleKey(B));
  const spans = buildSpans([{ index: 0, piece: 'x', left: 0, right: 1, style: R, subsetted: false }]);
  assert.deepEqual(toEditSpans(spans).map((s) => s.text), ['x']);
});

test('joinPieces gives the word gap to the left piece; invisible text never joins visible', () => {
  const o = (index: number, text: string, left: number, right: number, invisible = false): TextObjGeom => ({ index, text, left, right, bottom: 700, top: 712, baseline: 700, fontSize: 12, fontName: 'Helvetica', invisible });
  assert.deepEqual(joinPieces([o(0, 'Total:', 72, 105), o(1, '1,280', 109, 140)]), ['Total: ', '1,280']);
  const runs = groupTextRuns([o(0, 'Hello', 72, 100), o(1, 'world', 103, 130, true)]);
  assert.equal(runs.length, 2);
});

/** A synthetic scan: paper (textured) with dark "glyph" bars. */
function scan(w: number, h: number, bars: [number, number, number, number][], paper = [240, 236, 226]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const t = ((x * 7 + y * 13) % 5) - 2; // gentle texture
    data[i] = paper[0] + t; data[i + 1] = paper[1] + t; data[i + 2] = paper[2] + t; data[i + 3] = 255;
  }
  for (const [x0, y0, x1, y1] of bars) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * w + x) * 4;
    data[i] = 20; data[i + 1] = 22; data[i + 2] = 30;
  }
  return { width: w, height: h, data };
}

test('eraseText rewrites only the ink (+halo) and restores the paper colour', () => {
  // Stems 4 px wide, 30 px tall (a "line" of size ~40 px).
  const bars: [number, number, number, number][] = [];
  for (let x = 30; x < 330; x += 14) bars.push([x, 40, x + 4, 70]);
  const img = scan(400, 110, bars);
  const r = eraseText(img, { x: 10, y: 20, w: 380, h: 70 }, 40);
  assert.equal(r.inkOnly, true);
  // Every former ink pixel is now paper-coloured.
  let worst = 0;
  for (const [x0, y0, x1, y1] of bars) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = ((y - r.box.y) * r.box.w + (x - r.box.x)) * 4;
    worst = Math.max(worst, Math.abs(r.patch[i] - 240), Math.abs(r.patch[i + 1] - 236), Math.abs(r.patch[i + 2] - 226));
  }
  assert.ok(worst < 16, `ink replaced by paper (worst channel error ${worst})`);
  // Far-from-ink pixels are untouched (texture kept).
  const i = ((22 - r.box.y) * r.box.w + (12 - r.box.x)) * 4;
  assert.equal(r.patch[i], img.data[(22 * 400 + 12) * 4]);
  assert.ok(r.written < r.box.w * r.box.h * 0.6, 'did not repaint the whole box');
  assert.deepEqual(r.fg.map((v) => v < 60), [true, true, true]);
  assert.ok(Math.abs(r.bg[0] - 240) < 4);
  assert.equal(r.inkBox?.y0, 40);
});

test('eraseText weight read-back: thick stems read bold, thin stems regular', () => {
  const mk = (stem: number) => {
    const bars: [number, number, number, number][] = [];
    for (let x = 30; x < 330; x += 22) bars.push([x, 40, x + stem, 80]);
    return eraseText(scan(400, 120, bars), { x: 10, y: 20, w: 380, h: 80 }, 50);
  };
  assert.equal(mk(4).bold, false);
  assert.equal(mk(9).bold, true);
});

test('eraseText detects serif feet (wide runs on the baseline rows)', () => {
  const sans: [number, number, number, number][] = [];
  const serif: [number, number, number, number][] = [];
  for (let x = 30; x < 330; x += 24) {
    sans.push([x, 40, x + 4, 80]);
    serif.push([x, 40, x + 4, 80], [x - 5, 77, x + 9, 80]);
  }
  assert.equal(eraseText(scan(400, 120, sans), { x: 10, y: 20, w: 380, h: 80 }, 50).serif, false);
  assert.equal(eraseText(scan(400, 120, serif), { x: 10, y: 20, w: 380, h: 80 }, 50).serif, true);
});

test('eraseText falls back to filling the box when there is no ink contrast', () => {
  const r = eraseText(scan(200, 80, []), { x: 10, y: 10, w: 180, h: 60 }, 30);
  assert.equal(r.inkOnly, false);
});
