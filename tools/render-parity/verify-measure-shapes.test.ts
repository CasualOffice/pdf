// Unit: Measure math (distance / perimeter / area at a scale), the ink eraser's
// stroke splitting, and the cloud (cloudy-border) polygon geometry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  measure, parseScale, formatScale, coerceScale, realPerPoint, polygonArea, perimeter, pathLength, labelRect, kindForIntent, DEFAULT_SCALE,
} from '../../packages/pdf-sdk/src/measure.ts';
import { eraseInk, inkBounds, densify, strokeHit } from '../../packages/pdf-sdk/src/ink-erase.ts';
import { cloudGeometry, CLOUD_INTENSITY } from '../../packages/pdf-sdk/src/shapes.ts';

const inch = 72;
const scale10ft = { paperValue: 1, paperUnit: 'in', realValue: 10, realUnit: 'ft' } as const;

test('distance: 3.4 in on paper at 1 in = 10 ft is 34 ft', () => {
  const m = measure('distance', [{ x: 0, y: 0 }, { x: 3.4 * inch, y: 0 }], scale10ft);
  assert.equal(m.unit, 'ft');
  assert.ok(Math.abs(m.value - 34) < 1e-9);
  assert.equal(m.label, '34 ft');
});

test('distance uses the end points only; diagonal is Euclidean', () => {
  const m = measure('distance', [{ x: 0, y: 0 }, { x: 3 * inch, y: 4 * inch }], DEFAULT_SCALE);
  assert.equal(m.label, '5 in');
});

test('perimeter sums every segment of the open path', () => {
  const pts = [{ x: 0, y: 0 }, { x: inch, y: 0 }, { x: inch, y: inch }];
  assert.equal(pathLength(pts), 2 * inch);
  assert.equal(measure('perimeter', pts, scale10ft).label, '20 ft');
  assert.equal(perimeter(pts), 2 * inch + Math.hypot(inch, inch)); // closed variant
});

test('area: shoelace, orientation-free, squared scale', () => {
  const sq = [{ x: 0, y: 0 }, { x: 2 * inch, y: 0 }, { x: 2 * inch, y: inch }, { x: 0, y: inch }];
  assert.equal(polygonArea(sq), 2 * inch * inch);
  assert.equal(polygonArea([...sq].reverse()), 2 * inch * inch);
  const m = measure('area', sq, scale10ft); // 2 in² → 200 ft²
  assert.equal(m.unit, 'ft²');
  assert.equal(m.label, '200 ft²');
  assert.equal(polygonArea(sq.slice(0, 2)), 0);
});

test('metric scale: 1 cm = 1 m', () => {
  const s = parseScale('1 cm = 1 m')!;
  assert.ok(Math.abs(realPerPoint(s) - 2.54 / 72) < 1e-12);
  assert.equal(measure('distance', [{ x: 0, y: 0 }, { x: 72, y: 0 }], s).label, '2.54 m');
});

test('parseScale / formatScale round-trip; invalid input is rejected', () => {
  const s = parseScale('1in=10ft');
  assert.deepEqual(s, { paperValue: 1, paperUnit: 'in', realValue: 10, realUnit: 'ft' });
  assert.equal(formatScale(s!), '1 in = 10 ft');
  assert.equal(parseScale('1 in = 0 ft'), null);
  assert.equal(parseScale('1 parsec = 10 ft'), null);
  assert.equal(parseScale('ten in = 10 ft'), null);
});

test('coerceScale falls back to 1:1 on untrusted data', () => {
  assert.deepEqual(coerceScale({ paperValue: -1, paperUnit: 'in', realValue: 1, realUnit: 'ft' }), DEFAULT_SCALE);
  assert.deepEqual(coerceScale('nope'), DEFAULT_SCALE);
  assert.deepEqual(coerceScale(scale10ft), scale10ft);
});

test('measurement intents map back to their kinds', () => {
  assert.equal(kindForIntent('LineDimension'), 'distance');
  assert.equal(kindForIntent('PolyLineDimension'), 'perimeter');
  assert.equal(kindForIntent('PolygonDimension'), 'area');
  assert.equal(kindForIntent('LineArrow'), null);
});

test('label sits above a distance line, centred on an area', () => {
  const r = labelRect('distance', [{ x: 0, y: 100 }, { x: 200, y: 100 }], 40, 16);
  assert.equal(r.x, 80);
  assert.ok(r.y + r.h <= 100);
  const a = labelRect('area', [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], 40, 16);
  assert.deepEqual([a.x + a.w / 2, a.y + a.h / 2], [50, 50]);
});

// ── Eraser ─────────────────────────────────────────────────────────────────
const line = { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };

test('partial erase cuts a stroke in two where the eraser crosses it', () => {
  const { strokes, changed } = eraseInk([line], { x: 50, y: 0 }, 5, 'partial');
  assert.ok(changed);
  assert.equal(strokes.length, 2);
  const [left, right] = strokes;
  assert.ok(Math.max(...left.points.map((p) => p.x)) <= 45 + 1e-9);
  assert.ok(Math.min(...right.points.map((p) => p.x)) >= 55 - 1e-9);
});

test('a sparse (two-point) stroke is still cut mid-segment (densified)', () => {
  assert.ok(densify(line.points, 10).length >= 11);
  assert.ok(strokeHit(line, { x: 50, y: 3 }, 4));
  assert.equal(eraseInk([line], { x: 50, y: 3 }, 4, 'partial').strokes.length, 2);
});

test('whole-stroke erase removes only the strokes it touches', () => {
  const other = { points: [{ x: 0, y: 50 }, { x: 100, y: 50 }] };
  const { strokes } = eraseInk([line, other], { x: 10, y: 0 }, 3, 'stroke');
  assert.deepEqual(strokes, [other]);
});

test('missing the ink is a no-op; erasing an end trims it', () => {
  assert.equal(eraseInk([line], { x: 50, y: 40 }, 5, 'partial').changed, false);
  const t = eraseInk([line], { x: 0, y: 0 }, 10, 'partial');
  assert.equal(t.strokes.length, 1);
  assert.ok(Math.min(...t.strokes[0].points.map((p) => p.x)) >= 10 - 1e-9);
});

test('ink bounds pad by half the stroke width', () => {
  assert.deepEqual(inkBounds([line], 4), { origin: { x: -2, y: -2 }, size: { width: 104, height: 4 } });
  assert.equal(inkBounds([], 4), null);
});

// ── Cloud ──────────────────────────────────────────────────────────────────
test('cloud geometry: scalloped path + Rect grown by the scallop extent', () => {
  const v = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 200 }, { x: 100, y: 200 }];
  const g = cloudGeometry(v, 2, CLOUD_INTENSITY);
  assert.ok(g.pad > 1);
  assert.deepEqual(g.rect.origin, { x: 100 - g.pad, y: 100 - g.pad });
  assert.equal(g.rect.size.width, 200 + 2 * g.pad);
  assert.deepEqual(g.rectangleDifferences, { left: g.pad, top: g.pad, right: g.pad, bottom: g.pad });
  // Many Bézier curls, all within the grown Rect.
  const curls = (g.path.match(/C/g) ?? []).length;
  assert.ok(curls > 10, `expected scallops, got ${curls}`);
  const nums = (g.path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const xs = nums.filter((_, i) => i % 2 === 0);
  const ys = nums.filter((_, i) => i % 2 === 1);
  assert.ok(Math.min(...xs) >= g.rect.origin.x - 0.5 && Math.max(...xs) <= g.rect.origin.x + g.rect.size.width + 0.5);
  assert.ok(Math.min(...ys) >= g.rect.origin.y - 0.5 && Math.max(...ys) <= g.rect.origin.y + g.rect.size.height + 0.5);
});

// ── Stamps ─────────────────────────────────────────────────────────────────
test('stamp appearance is a one-page vector PDF sized to its text', async () => {
  const { buildStampAppearance, stampById, dynamicLine } = await import('../../packages/pdf-sdk/src/stamps.ts');
  const ok = await buildStampAppearance(stampById('approved')!);
  assert.equal(new TextDecoder().decode(ok.bytes.slice(0, 5)), '%PDF-');
  assert.ok(ok.width > ok.height && ok.height > 20);
  assert.equal(ok.contents, 'APPROVED');
  const wide = await buildStampAppearance(stampById('confidential')!);
  assert.ok(wide.width > ok.width, 'longer text → wider stamp');
  const when = new Date(2026, 11, 2, 15, 4);
  const dyn = await buildStampAppearance(stampById('dyn-reviewed')!, { name: 'Alice', when });
  assert.equal(dyn.contents, `REVIEWED ${dynamicLine('Alice', when)}`);
  assert.match(dyn.contents, /by Alice · 2 Dec 2026, 15:04/);
  assert.ok(dyn.height > ok.height, 'dynamic stamps add a name/date line');
});

test('cloud off: a plain polygon pads by half the stroke and has no /RD', () => {
  const g = cloudGeometry([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }], 4, 0);
  assert.equal(g.pad, 2);
  assert.equal(g.rectangleDifferences, undefined);
  assert.equal(g.path, 'M 0 0 L 10 0 L 0 10 Z');
});
