// E2E: editing a word inside a MIXED-STYLE line keeps every other part's style
// (fixtures/mixed.pdf, make-mixed-fixture.mjs).
//
//  1. WYSIWYG: the inline editor renders each span in its own style (bold stays
//     bold, italic italic, colour kept) and the editor's pixels ≈ the page's.
//  2. "Total: **1,280.00 EUR** due *now*" → change the amount to 1,300.00 →
//     PyMuPDF: the amount is still BOLD, "now" still italic + red, "Total:"
//     regular and unmoved, "due" not overlapped, the old amount gone.
//  3. Embedded-subset line "Paid by **Contoso** on *Friday* in full": select
//     "in full" and press ⌘B → only those words become bold; the rest keep
//     their faces.
//  4. Typing at the end of the bold span continues in bold (caret inherits).
//
// Usage: node tools/render-parity/verify-textedit-mixed.mjs  [SHOTS=dir]
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { tool } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const shots = process.env.SHOTS || null;
const port = 8263;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = p.startsWith('/fixtures/') ? join(here, normalize(p)) : join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });

/** PyMuPDF spans on the same BASELINE as the span containing `needle` (edited
 *  words are drawn as their own text block, so group by baseline, not by line). */
function spansOf(file, needle) {
  const py = `
import fitz, json, sys
d = fitz.open(sys.argv[1])
spans = [s for b in d[0].get_text('dict')['blocks'] for l in b.get('lines', []) for s in l['spans'] if s['text'].strip()]
hit = [s for s in spans if sys.argv[2] in s['text']]
out = []
if hit:
  y = hit[0]['origin'][1]
  row = sorted([s for s in spans if abs(s['origin'][1] - y) < 2], key=lambda s: s['bbox'][0])
  out = [dict(text=s['text'], font=s['font'], bold=bool(s['flags'] & 16) or 'Bold' in s['font'], italic=bool(s['flags'] & 2) or 'Italic' in s['font'] or 'Oblique' in s['font'], color=s['color'], x0=s['bbox'][0], x1=s['bbox'][2]) for s in row]
print(json.dumps(out))`;
  return JSON.parse(execFileSync('python3', ['-c', py, file, needle]).toString());
}
const allText = (file) => execFileSync('python3', ['-c', "import fitz,sys\nprint(fitz.open(sys.argv[1])[0].get_text())", file]).toString();

/** Select `word` inside the active editor (DOM selection). */
async function selectInEditor(word) {
  return page.evaluate((w) => {
    const ed = document.querySelector('.cpdf__textedit-input');
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.data.indexOf(w);
      if (i >= 0) {
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + w.length);
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(r);
        return true;
      }
    }
    return false;
  }, word);
}

const pngOf = async (buf) => PNG.sync.read(buf);
/** Ink agreement between two same-size renders: the share of each one's ink
 *  pixels (luminance < 140) that have ink in the other within `r` px. Doubled,
 *  shifted or re-sized text drops it sharply; anti-aliasing / hinting don't. */
function inkMatch(a, b, r = 2) {
  const W = a.width, H = a.height;
  const ink = (img) => { const m = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) { const k = i * 4; m[i] = 0.3 * img.data[k] + 0.59 * img.data[k + 1] + 0.11 * img.data[k + 2] < 140 ? 1 : 0; } return m; };
  const A = ink(a), B = ink(b);
  const near = (M, x, y) => { for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H && M[Y * W + X]) return true; } return false; };
  const share = (P, Q) => { let n = 0, ok = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (P[y * W + x]) { n++; if (near(Q, x, y)) ok++; } return n ? ok / n : 1; };
  return Math.min(share(A, B), share(B, A));
}

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/mixed.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await tool(page, /^Quick text edits|^Edit text/);
  const run1 = page.getByRole('button', { name: /^Edit text: Total: 1,280\.00 EUR due now/ });
  await run1.waitFor({ timeout: 30000 });
  await page.waitForTimeout(600);

  // ── 1. WYSIWYG: the editor looks like the page.
  const box = await run1.boundingBox();
  const clip = { x: box.x - 2, y: box.y - 2, width: box.width + 4, height: box.height + 4 };
  const before = await pngOf(await page.screenshot({ clip }));
  if (shots) await page.screenshot({ path: `${shots}/mixed-1-before.png` });
  await run1.hover();
  await page.waitForTimeout(400); // hover pre-reads the run's look
  await run1.click({ position: { x: box.width - 4, y: box.height / 2 } });
  const ed = page.locator('.cpdf__textedit-input');
  await ed.waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(700);
  const spans = await ed.locator('[data-si]').evaluateAll((els) => els.map((e) => {
    const cs = getComputedStyle(e);
    return { text: e.textContent, weight: Number(cs.fontWeight), style: cs.fontStyle, color: cs.color, family: cs.fontFamily, size: parseFloat(cs.fontSize) };
  }));
  console.log('editor spans:', JSON.stringify(spans));
  const sp = (t) => spans.find((s) => s.text.includes(t));
  assert(spans.length === 4, `editor renders 4 styled spans (got ${spans.length})`);
  assert(sp('1,280.00')?.weight >= 600 && sp('Total')?.weight < 600, 'editor: the amount is bold, "Total:" regular');
  assert(sp('now')?.style === 'italic' && /rgb\(19[0-9], 2[0-9], 2[0-9]\)/.test(sp('now')?.color || ''), 'editor: "now" italic and red');
  assert(/cpdf Arimo/.test(sp('Total')?.family || ''), 'editor types in the face the commit embeds (Arimo for Helvetica)');
  // The page is 612 pt wide; the run is 16 pt → font-size px = 16 × (page px / 612).
  const pagePx = await page.locator('.cpdf__textedit').first().evaluate((e) => e.getBoundingClientRect().width);
  const want = 16 * (pagePx / 612);
  assert(Math.abs(sp('Total').size - want) < 0.6, `editor font-size ${sp('Total').size.toFixed(2)}px ≈ PDF size × zoom ${want.toFixed(2)}px`);
  // Hide the caret + focus ring, then compare pixels with the page before editing.
  await page.addStyleTag({ content: '.cpdf__textedit-input{caret-color:transparent!important;box-shadow:none!important}.cpdf__textedit-fmt{display:none!important}' });
  await page.waitForTimeout(150);
  const during = await pngOf(await page.screenshot({ clip }));
  const m = inkMatch(before, during);
  console.log(`editor vs page ink match: ${(m * 100).toFixed(1)}%`);
  assert(m > 0.9, `WYSIWYG: the editor's glyphs land on the page's glyphs (${(m * 100).toFixed(1)}% ink agreement within 2 px, > 90%) — no doubled / shifted / re-sized text`);
  if (shots) await page.screenshot({ path: `${shots}/wysiwyg-editing.png` });

  // ── 2. Change the bold amount only.
  assert(await selectInEditor('1,280.00'), 'selected the amount inside the editor');
  await page.keyboard.type('1,300.00');
  await page.waitForTimeout(150);
  if (shots) await page.screenshot({ path: `${shots}/mixed-2-editing.png` });
  const typed = await ed.locator('[data-si]').evaluateAll((els) => els.map((e) => [e.textContent, Number(getComputedStyle(e).fontWeight)]));
  assert(typed.some(([t, w]) => t.includes('1,300.00') && w >= 600), 'typed digits inherit the bold span at the caret');
  await page.keyboard.press('Enter');
  await page.locator('.cpdf__placebanner', { hasText: 'Applying edit' }).waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);

  // ── 3. ⌘B on "in full" in the embedded-subset line.
  const run2 = page.getByRole('button', { name: /^Edit text: Paid by Contoso on Friday in full/ });
  await run2.waitFor({ timeout: 20000 });
  await run2.click();
  await ed.waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(500);
  assert(await selectInEditor('in full'), 'selected "in full"');
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(150);
  const toggled = await ed.locator('[data-si]').evaluateAll((els) => els.map((e) => [e.textContent, Number(getComputedStyle(e).fontWeight)]));
  assert(toggled.some(([t, w]) => t.includes('in full') && w >= 600), '⌘B made the selection bold in the editor');
  await page.keyboard.press('Enter');
  await page.locator('.cpdf__placebanner', { hasText: 'Applying edit' }).waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  if (shots) await page.screenshot({ path: `${shots}/mixed-3-after.png` });

  const dir = await mkdtemp(join(tmpdir(), 'mixed-'));
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.keyboard.press('Control+s')]);
  const out = join(dir, 'out.pdf');
  await dl.saveAs(out);

  const l1 = spansOf(out, '1,300.00');
  console.log('line 1 spans:', JSON.stringify(l1));
  const s1 = (t) => l1.find((s) => s.text.includes(t));
  assert(!!s1('1,300.00') && s1('1,300.00').bold, 'saved: the edited amount is still BOLD');
  assert(!!s1('now') && s1('now').italic && s1('now').color === 0xbf1a1a, 'saved: "now" is still italic and red');
  assert(!!s1('Total') && !s1('Total').bold && Math.abs(s1('Total').x0 - 72) < 0.5, 'saved: "Total:" is regular and did not move');
  // Same-width digits → "due" must not move (bboxes include the spaces, ~4.4 pt each).
  assert(!!s1('due') && !s1('due').bold && Math.abs(s1('due').x0 - 214.25) < 1 && s1('1,300.00').x1 - 4.5 <= s1('due').x0 + 4.5, 'saved: "due" is regular, did not move, and is not overlapped by the new amount');
  assert(Math.abs(s1('1,300.00').x0 - 113.74) < 0.6, 'saved: the new amount starts where the old one did');
  assert(!allText(out).includes('1,280.00'), 'saved: the old amount is gone from the page text');

  const l2 = spansOf(out, 'Contoso');
  console.log('line 2 spans:', JSON.stringify(l2));
  const s2 = (t) => l2.find((s) => s.text.includes(t));
  assert(!!s2('in full') && s2('in full').bold, 'saved: "in full" became bold');
  assert(s2('in full').x0 > s2('Friday').x1 + 2, 'saved: the space before "in full" is kept');
  assert(!!s2('Contoso') && s2('Contoso').bold && !!s2('Friday') && s2('Friday').italic && !s2('Paid').bold, 'saved: the other spans kept their faces (Contoso bold, Friday italic, Paid regular)');
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  console.log('DRIVER ERROR:', e.stack || e.message);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
