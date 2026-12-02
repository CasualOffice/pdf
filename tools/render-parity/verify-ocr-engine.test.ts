// Unit tests for the PaddleOCR pipeline math (packages/pdf-sdk/src/ocr/engine.ts).
// Run: node --experimental-transform-types --test tools/render-parity/verify-ocr-engine.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ctcCharset, ctcDecode, dbBoxes, detSize, parseDictFromYaml, recWidth, toBgrChw } from '../../packages/pdf-sdk/src/ocr/engine.ts';

test('detSize: long side → 960, both sides multiples of 32', () => {
  const { dw, dh } = detSize(1224, 1584);
  assert.equal(dh, 960);
  assert.equal(dw % 32, 0);
  assert.equal(dh % 32, 0);
  assert.ok(Math.abs(dw / dh - 1224 / 1584) < 0.05);
  assert.deepEqual(detSize(10, 10), { dw: 960, dh: 960 });
});

test('toBgrChw: channels are B, G, R planes with mean/std applied', () => {
  const px = new Uint8ClampedArray([255, 0, 0, 255]); // one pure-red pixel
  const t = toBgrChw(px, 1, 1, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
  assert.deepEqual(Array.from(t), [-1, -1, 1]); // B=0→-1, G=0→-1, R=1→+1
});

test('dbBoxes: finds separate lines, drops weak / tiny blobs, unclips, reads in order', () => {
  const w = 60;
  const h = 30;
  const prob = new Float32Array(w * h);
  const fill = (x0: number, y0: number, x1: number, y1: number, v: number) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) prob[y * w + x] = v;
  };
  fill(30, 18, 50, 24, 0.9); // second line (lower)
  fill(5, 4, 40, 10, 0.95); // first line (upper)
  fill(5, 14, 10, 16, 0.4); // weak blob (below box_thresh after threshold)
  fill(55, 2, 56, 3, 0.99); // 1px speck (below minSize)
  const boxes = dbBoxes(prob, w, h);
  assert.equal(boxes.length, 2);
  assert.ok(boxes[0].y0 < boxes[1].y0, 'top line first');
  assert.ok(boxes[0].x0 < 5 && boxes[0].x1 > 40, 'unclipped beyond the raw component');
  assert.ok(boxes[0].score > 0.9);
});

test('ctcDecode: argmax per step, collapse repeats, drop blank', () => {
  const chars = ['', 'a', 'b'];
  // steps: a a blank a b b
  const rows = [[0.1, 0.8, 0.1], [0.1, 0.8, 0.1], [0.9, 0.05, 0.05], [0.1, 0.7, 0.2], [0.1, 0.1, 0.8], [0.2, 0.1, 0.7]];
  const probs = new Float32Array(rows.flat());
  const { text, score } = ctcDecode(probs, rows.length, 3, chars);
  assert.equal(text, 'aab');
  assert.ok(score > 0.7 && score <= 1);
});

test('parseDictFromYaml: block list with plain, quoted and escaped scalars', () => {
  const yml = [
    'PostProcess:',
    '  name: CTCLabelDecode',
    '  character_dict:',
    '  - a',
    "  - ''''",
    '  - "\\""',
    "  - '#'",
    '  - 一',
    'Other: 1',
  ].join('\n');
  assert.deepEqual(parseDictFromYaml(yml), ['a', "'", '"', '#', '一']);
});

test('ctcCharset: blank first; trailing space only when the model has room', () => {
  assert.deepEqual(ctcCharset(['a', 'b'], 4), ['', 'a', 'b', ' ']);
  assert.deepEqual(ctcCharset(['a', 'b'], 3), ['', 'a', 'b']);
});

test('recWidth: keeps aspect at 48px tall, bounded', () => {
  assert.equal(recWidth(480, 48), 480);
  assert.equal(recWidth(10, 48), 16);
  assert.equal(recWidth(1e6, 10), 3200);
});
