// Unit: the shared floating placement (object bar, split menus) — below by
// default, flips above only when there's no room, clamped into the boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFloatingPosition } from '../../packages/pdf-sdk/src/ui/floating.ts';

const boundary = { left: 0, top: 100, width: 1000, height: 700 }; // page area 100..800
const size = { width: 200, height: 40 };

test('opens below the anchor when it fits', () => {
  const p = computeFloatingPosition({ left: 300, top: 200, width: 100, height: 50 }, size, boundary, { gap: 10 });
  assert.equal(p.side, 'below');
  assert.equal(p.top, 260);
  assert.equal(p.left, 300);
});

test('flips above near the bottom edge (never under the status bar)', () => {
  const p = computeFloatingPosition({ left: 300, top: 740, width: 100, height: 40 }, size, boundary, { gap: 10 });
  assert.equal(p.side, 'above');
  assert.equal(p.top, 740 - 10 - 40);
});

test('prefer above but no room → below (a menu never covers the header)', () => {
  const p = computeFloatingPosition({ left: 10, top: 105, width: 30, height: 30 }, size, boundary, { prefer: 'above', gap: 4 });
  assert.equal(p.side, 'below');
});

test('clamped horizontally and centred when asked', () => {
  const p = computeFloatingPosition({ left: 950, top: 300, width: 40, height: 40 }, size, boundary, { align: 'center', margin: 8 });
  assert.equal(p.left, 1000 - 8 - 200);
});

test('neither side fits → the roomier side, clamped inside', () => {
  const p = computeFloatingPosition({ left: 100, top: 120, width: 100, height: 660 }, size, boundary, { margin: 8 });
  assert.ok(p.top >= 108 && p.top + size.height <= 792);
});
