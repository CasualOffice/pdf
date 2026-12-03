// Unit tests: text-edit fidelity helpers — run geometry (textedit-geom.ts),
// sfnt surgery for extracted / subset fonts (textedit-sfnt.ts), the PDFium
// subset builder (textedit-direct.ts) and the text state carried on styles.
// Pure — no PDFium / DOM.
//   node --experimental-transform-types --test tools/render-parity/verify-textedit-fidelity.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyDecoration, decorationCss, editorTransform, frameBox, fromFrame, mapU, matrixInfo, stretchAlong, toFrame, type Matrix,
} from '../../packages/pdf-sdk/src/textedit-geom.ts';
import { buildCffWebFont, cmapTable, readSfnt, type2Charstring, withUnicodeCmap, writeSfnt, type OutlineGlyph } from '../../packages/pdf-sdk/src/textedit-sfnt.ts';
import { kernsFor, pdfiumStandardName, sameFace, subsetForPdfium } from '../../packages/pdf-sdk/src/textedit-direct.ts';
import { pickStyle, sameStyle, styleKey, type SpanStyle } from '../../packages/pdf-sdk/src/textedit-spans.ts';
import fontkit from '../../packages/pdf-sdk/src/fontkit.ts';

const here = dirname(fileURLToPath(import.meta.url));
const close = (a: number, b: number, t = 1e-6) => assert.ok(Math.abs(a - b) <= t, `${a} ≈ ${b}`);
const rot = (deg: number, x = 0, y = 0, s = 1): Matrix => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r) * s, Math.sin(r) * s, -Math.sin(r) * s, Math.cos(r) * s, x, y];
};

// ── Matrix → frame / CSS transform ──────────────────────────────────────────
test('matrixInfo: upright, rotated, Tz-stretched and scaled text', () => {
  const up = matrixInfo([1, 0, 0, 1, 72, 700]);
  assert.equal(up.upright, true);
  close(up.angle, 0);
  const r30 = matrixInfo(rot(30));
  assert.equal(r30.upright, false);
  close(r30.angle, 30, 1e-9);
  close(r30.dir[0], Math.cos(Math.PI / 6));
  close(r30.up[1], Math.cos(Math.PI / 6));
  const r90 = matrixInfo(rot(90));
  close(r90.angle, 90, 1e-9);
  const tz = matrixInfo([1.3, 0, 0, 1, 0, 0]);
  assert.equal(tz.upright, true);
  close(tz.hscale, 1.3);
  close(tz.vscale, 1);
  const big = matrixInfo([2, 0, 0, 2, 0, 0]); // CTM-scaled: rendered size = design × 2
  close(big.vscale, 2);
});

test('editorTransform: identity → none; rotation is mirrored into CSS (y-down); size divided out', () => {
  assert.equal(editorTransform([1, 0, 0, 1, 50, 50]), null);
  assert.equal(editorTransform([2, 0, 0, 2, 0, 0]), null, 'uniform scale is the font size, not a transform');
  const m30 = editorTransform(rot(30, 0, 0, 2))!;
  const v = /matrix\(([^)]+)\)/.exec(m30)![1].split(',').map(Number);
  close((Math.atan2(v[1], v[0]) * 180) / Math.PI, -30, 1e-4);
  close(Math.hypot(v[0], v[1]), 1, 1e-5);
  const tz = /matrix\(([^)]+)\)/.exec(editorTransform([1.3, 0, 0, 1, 0, 0])!)![1].split(',').map(Number);
  assert.deepEqual(tz.slice(0, 4), [1.3, 0, 0, 1]);
  // Skewed (italic-by-matrix) text keeps its shear.
  const sk = /matrix\(([^)]+)\)/.exec(editorTransform([1, 0, 0.2, 1, 0, 0])!)![1].split(',').map(Number);
  close(sk[2], -0.2 / Math.hypot(0.2, 1), 1e-5);
});

test('toFrame / fromFrame round-trip and frameBox of a rotated box', () => {
  const o: [number, number] = [100, 200];
  const d = matrixInfo(rot(30)).dir;
  const p = fromFrame(40, 5, o, d);
  const [u, v] = toFrame(p, o, d);
  close(u, 40, 1e-9);
  close(v, 5, 1e-9);
  const box = frameBox([fromFrame(0, -2, o, d), fromFrame(50, -2, o, d), fromFrame(50, 10, o, d), fromFrame(0, 10, o, d)], o, d);
  close(box.u0, 0, 1e-9); close(box.u1, 50, 1e-9); close(box.v0, -2, 1e-9); close(box.v1, 10, 1e-9);
});

// ── Decorations ──────────────────────────────────────────────────────────────
const deco = (box: { u0: number; u1: number; v0: number; v1: number }, o: Partial<Parameters<typeof classifyDecoration>[1]> = {}) =>
  classifyDecoration(box, { em: 16, runU: [0, 180], strokeWidth: 0, stroked: false, filled: true, before: false, ...o });

test('classifyDecoration: underline, strike-through, overline, background, and non-decorations', () => {
  assert.equal(deco({ u0: 0, u1: 180, v0: -2.6, v1: -1.5 })?.kind, 'underline');
  assert.equal(deco({ u0: 0, u1: 130, v0: 4.3, v1: 4.3 }, { stroked: true, filled: false, strokeWidth: 1, runU: [0, 130] })?.kind, 'strike');
  assert.equal(deco({ u0: 0, u1: 180, v0: 12.5, v1: 13.2 })?.kind, 'overline');
  assert.equal(deco({ u0: -2, u1: 182, v0: -4, v1: 16 }, { before: true })?.kind, 'background');
  assert.equal(deco({ u0: -2, u1: 182, v0: -4, v1: 16 }, { before: false }), null, 'a box painted ON TOP is not a background');
  assert.equal(deco({ u0: 0, u1: 3, v0: -2, v1: -1 }), null, 'too short');
  assert.equal(deco({ u0: 300, u1: 500, v0: -2, v1: -1 }), null, 'beside the run, not under it');
  assert.equal(deco({ u0: 0, u1: 180, v0: -30, v1: -29 }), null, 'a rule well below the line');
  // The stroke width is the thickness of a hairline path.
  close(deco({ u0: 0, u1: 180, v0: -2, v1: -2 }, { stroked: true, filled: false, strokeWidth: 0.8 })!.thickness, 0.8);
});

test('mapU: unchanged before, stretched inside, shifted after', () => {
  // Replaced [50, 100] by text ending at 130 → everything after moves +30.
  assert.equal(mapU(10, 50, 100, 130, 30), 10);
  assert.equal(mapU(50, 50, 100, 130, 30), 50);
  close(mapU(75, 50, 100, 130, 30), 90);
  close(mapU(100, 50, 100, 130, 30), 130);
  close(mapU(150, 50, 100, 130, 30), 180);
  // Shrinking.
  close(mapU(100, 50, 100, 70, -30), 70);
});

test('stretchAlong: endpoints map, thickness and baseline distance kept (upright and 30°)', () => {
  for (const deg of [0, 30, 90]) {
    const d = matrixInfo(rot(deg)).dir;
    const o: [number, number] = [72, 300];
    const t = stretchAlong(d, o, 0, 100, 0, 140);
    const ap = (p: [number, number]): [number, number] => [t[0] * p[0] + t[2] * p[1] + t[4], t[1] * p[0] + t[3] * p[1] + t[5]];
    const a = toFrame(ap(fromFrame(0, -2, o, d)), o, d);
    const b = toFrame(ap(fromFrame(100, -2, o, d)), o, d);
    const c = toFrame(ap(fromFrame(100, -3, o, d)), o, d);
    close(a[0], 0, 1e-6); close(a[1], -2, 1e-6);
    close(b[0], 140, 1e-6); close(b[1], -2, 1e-6);
    close(b[1] - c[1], 1, 1e-6); // thickness unchanged
  }
});

test('decorationCss: underline offset from the baseline, strike, background', () => {
  const css = decorationCss([{ kind: 'underline', color: 'rgb(13, 77, 204)', thickness: 1.1, offset: -2.05 }], 2);
  assert.equal(css['text-decoration-line'], 'underline');
  assert.equal(css['text-decoration-color'], 'rgb(13, 77, 204)');
  assert.equal(css['text-decoration-thickness'], '2.20px');
  assert.equal(css['text-underline-offset'], '3.00px');
  assert.equal(decorationCss([{ kind: 'strike', color: 'red', thickness: 1, offset: 4.3 }], 1)['text-decoration-line'], 'line-through');
  assert.equal(decorationCss([{ kind: 'background', color: 'yellow', thickness: 20, offset: 6 }], 1)['background-color'], 'yellow');
});

// ── Text state on styles ─────────────────────────────────────────────────────
const S = (o: Partial<SpanStyle> = {}): SpanStyle => ({ fontBaseName: 'Helvetica', fontFamily: 'sans-serif', fontWeight: 400, fontItalic: false, fontSizePt: 16, color: 'rgb(0, 0, 0)', ...o });

test('style identity includes render mode / opacity / stroke, not the editor face id', () => {
  assert.notEqual(styleKey(S()), styleKey(S({ renderMode: 1, stroke: 'rgb(204, 26, 26)' })));
  assert.notEqual(styleKey(S()), styleKey(S({ opacity: 0.45 })));
  assert.ok(sameStyle(S({ faceId: 'e1' }), S()), 'faceId is display-only');
  assert.ok(sameStyle(S({ renderMode: 4 }), S({ renderMode: 0 })), 'clip variants (4–7) paint like 0–3');
  const p = pickStyle(S({ tc: 1.5, tw: 6, renderMode: 1, stroke: 'red', strokeWidth: 0.8, opacity: 0.5, faceId: 'x' }));
  assert.deepEqual([p.tc, p.tw, p.renderMode, p.stroke, p.strokeWidth, p.opacity, p.faceId], [1.5, 6, 1, 'red', 0.8, 0.5, 'x']);
  assert.ok(!('tc' in pickStyle(S())), 'absent state stays absent');
});

test('sameFace / standard names', () => {
  assert.ok(sameFace(S({ fontBaseName: 'Lora-Regular' }), S({ fontBaseName: 'lora-regular', color: 'red' })));
  assert.ok(!sameFace(S(), S({ fontWeight: 700 })));
  assert.equal(pdfiumStandardName(S({ fontWeight: 700 })), 'Helvetica-Bold');
  assert.equal(pdfiumStandardName(S({ fontBaseName: 'Times New Roman', fontFamily: 'serif', fontItalic: true })), 'Times-Italic');
  assert.equal(pdfiumStandardName(S({ fontBaseName: 'Courier', fontWeight: 700, fontItalic: true })), 'Courier-BoldOblique');
});

// ── sfnt surgery ─────────────────────────────────────────────────────────────
test('cmapTable: format 4 + 12 round-trip through fontkit', () => {
  const lora = readFileSync(join(here, 'fixtures/lora-latin-test.ttf'));
  const f = fontkit.create(lora as never) as never as { glyphForCodePoint(cp: number): { id: number } };
  const map = new Map<number, number>([[0x41, f.glyphForCodePoint(0x41).id], [0x42, f.glyphForCodePoint(0x42).id], [0x7a, f.glyphForCodePoint(0x7a).id], [0x20ac, f.glyphForCodePoint(0x20ac).id]]);
  const sf = readSfnt(new Uint8Array(lora))!;
  sf.tables.set('cmap', cmapTable(map));
  const re = fontkit.create(Buffer.from(writeSfnt(sf)) as never) as never as { glyphForCodePoint(cp: number): { id: number } };
  for (const [cp, gid] of map) assert.equal(re.glyphForCodePoint(cp).id, gid, `U+${cp.toString(16)}`);
  assert.equal(re.glyphForCodePoint(0x43).id, 0, 'unmapped → .notdef');
});

test('withUnicodeCmap completes a cmap-less subset (as embedded in PDFs) into a loadable font', async () => {
  // A fontkit subset is exactly what pdf-lib embeds: glyf/loca/hmtx… but no cmap / name / OS/2 / post.
  const lora = fontkit.create(readFileSync(join(here, 'fixtures/lora-latin-test.ttf')) as never) as never as {
    glyphForCodePoint(cp: number): { id: number; advanceWidth: number }; createSubset(): { includeGlyph(g: unknown): number; encodeStream(): NodeJS.EventEmitter };
  };
  const sub = lora.createSubset();
  const map = new Map<number, number>();
  for (const ch of 'Garden') map.set(ch.codePointAt(0)!, sub.includeGlyph(lora.glyphForCodePoint(ch.codePointAt(0)!)));
  const raw: Uint8Array = await new Promise((res) => { const parts: Uint8Array[] = []; sub.encodeStream().on('data', (b: Uint8Array) => parts.push(b)).on('end', () => res(Buffer.concat(parts))); });
  assert.ok(!readSfnt(raw)!.tables.has('cmap'), 'the raw subset has no cmap');
  const web = withUnicodeCmap(raw, map, { family: 'cpdf-emb-test', postscript: 'cpdf-emb-test' }, { replaceName: true })!;
  const t = readSfnt(web)!;
  for (const tag of ['cmap', 'name', 'OS/2', 'post', 'head', 'hhea', 'hmtx', 'maxp', 'glyf', 'loca']) assert.ok(t.tables.has(tag), `has ${tag}`);
  const f = fontkit.create(Buffer.from(web) as never) as never as { glyphForCodePoint(cp: number): { id: number; advanceWidth: number }; postscriptName: string };
  assert.equal(f.postscriptName, 'cpdf-emb-test');
  for (const ch of 'Garden') {
    const g = f.glyphForCodePoint(ch.codePointAt(0)!);
    assert.ok(g.id > 0, `"${ch}" maps to a glyph`);
    assert.equal(g.advanceWidth, lora.glyphForCodePoint(ch.codePointAt(0)!).advanceWidth, `"${ch}" keeps its advance`);
  }
  // head.checkSumAdjustment makes the whole-font checksum 0xB1B0AFBA.
  let sum = 0;
  for (let i = 0; i < web.length; i += 4) sum = (sum + (((web[i] << 24) | ((web[i + 1] ?? 0) << 16) | ((web[i + 2] ?? 0) << 8) | (web[i + 3] ?? 0)) >>> 0)) >>> 0;
  assert.equal(sum, 0xb1b0afba);
  assert.equal(withUnicodeCmap(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), map, { family: 'x', postscript: 'x' }), null, 'not an sfnt (bare CFF / Type 1) → null');
});

test('subsetForPdfium: a small TrueType subset with a Unicode cmap and the real PostScript name', async () => {
  const lora = new Uint8Array(readFileSync(join(here, 'fixtures/lora-latin-test.ttf')));
  const sub = (await subsetForPdfium(lora, 'zone'))!;
  assert.ok(sub && sub.length < lora.length / 2, `subset is small (${sub.length} < ${lora.length} bytes)`);
  const f = fontkit.create(Buffer.from(sub) as never) as never as { glyphForCodePoint(cp: number): { id: number }; postscriptName: string; numGlyphs: number };
  assert.equal(f.postscriptName, 'Lora-Regular');
  for (const ch of 'zone ') assert.ok(f.glyphForCodePoint(ch.codePointAt(0)!).id > 0, `"${ch}" present`);
  assert.equal(f.glyphForCodePoint(0x51).id, 0, '"Q" not included');
  assert.equal(await subsetForPdfium(lora, '漢'), null, 'a character the font lacks → null (caller falls back)');
});

// ── CFF synthesis (bare CFF / Type 1 programs → OpenType-CFF web font) ───────
test('buildCffWebFont: outlines of a CFF font round-trip into a loadable OpenType-CFF face', () => {
  // The "program" is the bare CFF of a fonttools-built fixture; its outlines are
  // what PDFium hands back (here read with fontkit), and must come out identical.
  const otf = readFileSync(join(here, 'fixtures/lora-cff-test.otf'));
  type G = { id: number; advanceWidth: number; path: { commands: { command: string; args: number[] }[]; cbox: { minX: number; minY: number; maxX: number; maxY: number } } };
  const src = fontkit.create(otf as never) as never as { glyphForCodePoint(cp: number): G; unitsPerEm: number };
  assert.equal(src.unitsPerEm, 1000);
  const glyphs: OutlineGlyph[] = [];
  for (const ch of 'Bare CFF caption') {
    const cp = ch.codePointAt(0)!;
    if (glyphs.some((g) => g.cp === cp)) continue;
    const g = src.glyphForCodePoint(cp);
    const path: OutlineGlyph['path'] = [];
    let cx = 0, cy = 0;
    for (const c of g.path.commands) {
      if (c.command === 'moveTo') { path.push(['M', c.args[0], c.args[1]]); [cx, cy] = c.args; }
      else if (c.command === 'lineTo') { path.push(['L', c.args[0], c.args[1]]); [cx, cy] = c.args; }
      else if (c.command === 'bezierCurveTo') { path.push(['C', ...(c.args as [number, number, number, number, number, number])]); cx = c.args[4]; cy = c.args[5]; }
      else if (c.command === 'quadraticCurveTo') {
        const [qx, qy, x, y] = c.args;
        path.push(['C', cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y]);
        cx = x; cy = y;
      }
    }
    glyphs.push({ cp, advance: g.advanceWidth, path });
  }
  const web = buildCffWebFont(glyphs, { family: 'cpdf-emb-cff', postscript: 'cpdf-emb-cff' });
  const t = readSfnt(web)!;
  assert.equal(t.flavor, 0x4f54544f, 'OTTO');
  for (const tag of ['CFF ', 'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post']) assert.ok(t.tables.has(tag), `has ${tag}`);
  const out = fontkit.create(Buffer.from(web) as never) as never as { glyphForCodePoint(cp: number): G; postscriptName: string };
  assert.equal(out.postscriptName, 'cpdf-emb-cff');
  for (const g of glyphs) {
    const a = src.glyphForCodePoint(g.cp), b = out.glyphForCodePoint(g.cp);
    assert.ok(b.id > 0, `U+${g.cp.toString(16)} mapped`);
    assert.equal(b.advanceWidth, a.advanceWidth, `"${String.fromCodePoint(g.cp)}" advance`);
    if (g.path.length) for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) close(b.path.cbox[k], a.path.cbox[k], 1);
  }
});

test('type2Charstring: width, relative moves, curves, endchar', () => {
  const cs = Array.from(type2Charstring({ advance: 500, path: [['M', 10, 0], ['L', 110, 0], ['C', 110, 50, 60, 100, 10, 100]] }));
  // 500 → 2-byte int; 10 0 rmoveto; 100 0 rlineto; 0 50 -50 50 -50 0 rrcurveto; endchar
  assert.deepEqual(cs, [248, 136, 149, 139, 21, 239, 139, 5, 139, 189, 89, 189, 89, 139, 8, 14]);
});

// ── Pair kerning for new characters ─────────────────────────────────────────
test('kernsFor: standard-14 AFM pairs and a font program', async () => {
  const k = await kernsFor('AVAW', { std: 'Helvetica-Bold' });
  assert.deepEqual(k, [0, -80, -80, -60], `Helvetica-Bold AFM KPX (got ${k})`);
  assert.deepEqual(await kernsFor('xy', { std: 'NotAFont' }), [0, 0]);
  const arimo = new Uint8Array(readFileSync(join(here, '../../packages/pdf-sdk/src/fonts/Arimo.ttf')));
  const ka = await kernsFor('AV', { bytes: arimo });
  assert.ok(ka[1] < 0, `Arimo kerns "AV" (got ${ka[1]})`);
});
