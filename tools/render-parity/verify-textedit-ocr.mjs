// E2E: editing text on a SCANNED page after OCR replaces what the reader SEES.
//
// scanned.pdf is an image-only page; "Make searchable" adds an invisible OCR
// text layer. Editing "Bill to: Northwind Traders" → "Bill to: Acme" must:
//  - open a WYSIWYG editor that matches the scan (size ≈ the ink, dark ink
//    colour, a sans face) over an ERASED copy of the line — no doubled text;
//  - after commit: the old words are GONE from the visible render (the pixels
//    where "Northwind Traders" was are paper), the new words are drawn once,
//    visibly; no "font substituted" banner;
//  - search finds "Acme", not "Northwind"; the saved PDF's text has the new
//    words (visible), not the old ones (visible or invisible).
// Note: downloads the PaddleOCR models (~21 MB) on first run, like verify-ocr.
//
// Usage: node tools/render-parity/verify-textedit-ocr.mjs   [SHOTS=dir]
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { tool } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const shots = process.env.SHOTS || null;
const port = 8264;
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

const totalFor = async (term) => {
  const input = page.locator('input[aria-label="Find in document"]');
  if (!(await input.isVisible().catch(() => false))) await page.getByRole('button', { name: /^Find in document/ }).click();
  await input.waitFor({ state: 'visible', timeout: 5000 });
  await input.fill('');
  await input.fill(term);
  let total = 0;
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(300);
    const txt = (await page.locator('.cpdf__search-count').textContent().catch(() => '')) || '0/0';
    total = Number(txt.split('/')[1] || 0);
    if (total > 0) break;
  }
  return total;
};

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/scanned.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: 'Make searchable' }).click({ timeout: 30000 });
  await page.locator('[data-testid=ocr-done]').waitFor({ timeout: 300000 });
  await page.waitForTimeout(600);
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await tool(page, /^Quick text edits|^Edit text/);
  const run = page.getByRole('button', { name: /^Edit text: Bill to: Northwind Traders/ });
  await run.waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  if (shots) await page.screenshot({ path: `${shots}/ocr-edit-fixed-1-runs.png` });
  const box = await run.boundingBox();

  // ── WYSIWYG editor over an erased line.
  await run.click();
  const ed = page.locator('.cpdf__textedit-input');
  await ed.waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(700);
  const st = await ed.locator('[data-si]').first().evaluate((e) => {
    const cs = getComputedStyle(e);
    const r = document.createRange();
    r.selectNodeContents(e);
    const rc = r.getBoundingClientRect();
    return { family: cs.fontFamily, size: parseFloat(cs.fontSize), color: cs.color, top: rc.top, bottom: rc.bottom, left: rc.left, right: rc.right };
  });
  console.log('editor style:', JSON.stringify(st), 'run box:', JSON.stringify(box));
  const [r, g, b] = st.color.match(/\d+/g).map(Number);
  assert(/cpdf (Arimo|Tinos)/.test(st.family), `editor types in the matched face (${st.family.split(',')[0]})`);
  assert(r < 90 && g < 90 && b < 90, `editor colour is the scan's ink colour (${st.color})`);
  // The scan's cap height is ~0.72 × the font size; the OCR box is about the line height.
  assert(st.size > box.height * 0.6 && st.size < box.height * 1.6, `editor font-size ${st.size.toFixed(1)}px matches the scanned line (box ${box.height.toFixed(1)}px)`);
  assert(Math.abs(st.left - box.x) < box.height * 0.6, `editor starts where the scanned words start (Δx ${(st.left - box.x).toFixed(1)}px)`);
  const cover = page.locator('img.cpdf__textedit-cover');
  assert((await cover.count()) === 1, 'the line is covered by an erased copy of the scan while editing (no doubled text)');
  if (shots) await page.screenshot({ path: `${shots}/ocr-edit-fixed-2-editing.png` });

  // ── Commit a shorter line.
  await ed.fill('Bill to: Acme');
  await page.keyboard.press('Enter');
  await page.locator('.cpdf__placebanner', { hasText: 'Applying edit' }).waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const banner = (await page.locator('.cpdf__placebanner').first().textContent()) || '';
  console.log('banner:', banner);
  assert(!/substitute/i.test(banner), 'no "font substituted" warning for a scanned line');
  assert(/Scanned text replaced/.test(banner), 'banner explains the scanned-line edit');
  if (shots) await page.screenshot({ path: `${shots}/ocr-edit-fixed-3-after.png` });

  // ── Search finds the new words, not the old.
  await page.getByRole('button', { name: /^Done/ }).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  assert((await totalFor('Acme')) >= 1, 'search finds the new words');
  assert((await totalFor('Northwind')) === 0, 'search no longer finds the old words');

  // ── Saved PDF: the visible render and the text.
  const dir = await mkdtemp(join(tmpdir(), 'ocredit-'));
  const out = join(dir, 'out.pdf');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.keyboard.press('Control+s')]);
  await dl.saveAs(out);
  const py = `
import fitz, json, sys
d = fitz.open(sys.argv[1]); p = d[0]
words = p.get_text('words')
vis = []
for t in p.get_texttrace():
    if t['type'] != 3:
        vis.append(''.join(chr(c[0]) for c in t['chars']))
acme = [w for w in words if w[4] == 'Acme']
old = [w for w in words if w[4] in ('Northwind', 'Traders')]
res = dict(text=p.get_text(), visible=' '.join(vis), acme=len(acme), old=len(old))
# The pixels where "Northwind Traders" was (right of the new text, same line) must be paper.
bill = [w for w in words if w[4].startswith('Bill')]
if bill and acme:
    y0, y1 = bill[0][1], bill[0][3]
    x0 = acme[0][2] + 4
    pix = p.get_pixmap(dpi=150, clip=fitz.Rect(x0, y0, x0 + 200, y1))
    s = pix.samples; n = pix.n; dark = 0
    for i in range(0, len(s), n):
        if min(s[i], s[i+1], s[i+2]) < 150: dark += 1
    res['tailDark'] = dark; res['tailPx'] = pix.width * pix.height
    pix2 = p.get_pixmap(dpi=150, clip=fitz.Rect(bill[0][0], y0, acme[0][2], y1))
    s2 = pix2.samples; res['newInk'] = sum(1 for i in range(0, len(s2), pix2.n) if min(s2[i], s2[i+1], s2[i+2]) < 150)
print(json.dumps(res))`;
  const res = JSON.parse(execFileSync('python3', ['-c', py, out]).toString());
  console.log('saved:', JSON.stringify({ ...res, text: res.text.slice(0, 120) }));
  assert(res.acme === 1, `the new word is in the saved text exactly once (${res.acme})`);
  assert(res.old === 0, 'the old words are gone from the saved text (visible and invisible)');
  assert(/Acme/.test(res.visible), 'the new words are VISIBLE text (not only the invisible OCR layer)');
  assert(res.tailDark !== undefined && res.tailDark < res.tailPx * 0.003, `the old words are gone from the visible render (${res.tailDark} dark px where "Northwind Traders" was)`);
  assert(res.newInk > 200, `the new words are drawn on the page (${res.newInk} ink px)`);
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  console.log('DRIVER ERROR:', e.stack || e.message);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
