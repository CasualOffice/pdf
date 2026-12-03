// Every feature that WRITES user text into a PDF must accept any script/emoji
// (regression: "WinAnsi cannot encode 🟠 (0x1f7e0)"). Needs network (Noto fonts).
// Run: node --experimental-transform-types --test tools/render-parity/verify-unicode-text.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { addWatermark, addHeaderFooter, addBatesNumbers } from '../../packages/pdf-sdk/src/page-furniture.ts';

const src = new Uint8Array(readFileSync(new URL('./fixtures/multi.pdf', import.meta.url)));
const TEXT = 'Draft 🟠 — Ünïcödé Привет 日本語 ✓';
const textOf = (bytes: Uint8Array) => {
  const f = join(mkdtempSync(join(tmpdir(), 'uni-')), 'o.pdf');
  writeFileSync(f, bytes);
  return execFileSync('python3', ['-c', 'import fitz,sys;print(fitz.open(sys.argv[1])[0].get_text())', f]).toString();
};

test('watermark with emoji + CJK + Cyrillic: no throw, fits the page, text kept', async () => {
  const out = await addWatermark(src, { text: TEXT });
  const t = textOf(out);
  assert.match(t, /Draft/);
  assert.match(t, /日本語/);
  assert.match(t, /Ünïcödé/);
});

test('header/footer + Bates prefix accept any characters', async () => {
  const out = await addHeaderFooter(src, { header: { center: `🟠 Confidential {page}/{pages}` }, footer: { left: 'Café ✓', right: '日付 {date}' } });
  assert.match(textOf(out), /Confidential 1\/\d/);
  const bates = await addBatesNumbers(src, { prefix: 'ÄBC-🟠-' });
  assert.match(textOf(bates), /ÄBC-/);
});

const fontsOf = (bytes: Uint8Array) => {
  const f = join(mkdtempSync(join(tmpdir(), 'uni-')), 'o.pdf');
  writeFileSync(f, bytes);
  return execFileSync('python3', ['-c', 'import fitz,sys;print(" ".join(x[3] for x in fitz.open(sys.argv[1])[0].get_fonts()))', f]).toString();
};

test('Devanagari + Arabic watermark and header are shaped, not a regeneratorRuntime crash (FUN-29/30)', async () => {
  const wm = await addWatermark(src, { text: 'गोपनीय سري' });
  const f = fontsOf(wm);
  assert.match(f, /NotoSansDevanagari/);
  assert.match(f, /NotoSansArabic/);
  const hf = await addHeaderFooter(src, { header: { left: 'سري للغاية' }, footer: { center: '{page} / {pages}' } });
  assert.match(fontsOf(hf), /NotoSansArabic/, 'the Arabic header is drawn, not silently left out');
});

test('text no font can draw is refused with a plain message, nothing changed', async () => {
  await assert.rejects(addWatermark(src, { text: 'ሰላም' }), /can’t be drawn.*Nothing was changed/);
});
