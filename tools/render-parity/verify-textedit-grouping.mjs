// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E: Edit-text must split visually separate things on one baseline into
// separate editable runs (gap / column / size jump / symbol bullet) while a
// justified line stays ONE run — and editing one phrase must leave its
// neighbour unchanged and in place in the saved PDF.
//
// Fixture: fixtures/grouping.pdf (make-grouping-fixture.mjs). Needs the built
// web app (pnpm build:web) and python3 + PyMuPDF.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { tool, appMenu } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.ttf': 'font/ttf' };
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = p.startsWith('/fixtures/') ? join(here, normalize(p)) : join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end('nf'); }
});
const port = 8191;
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 1200 } });
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };

/** Spans of page 1 of a PDF via PyMuPDF: [{text, x0, y0}]. */
const spans = (file) => JSON.parse(execFileSync('python3', ['-c',
  "import fitz,sys,json\nd=fitz.open(sys.argv[1])\nout=[]\nfor b in d[0].get_text('dict')['blocks']:\n  for l in b.get('lines',[]):\n    for s in l['spans']:\n      out.append({'text':s['text'],'x0':s['bbox'][0],'y0':s['bbox'][1],'origin':s['origin']})\nprint(json.dumps(out))",
  file], { timeout: 20000 }).toString());

/** Editable run boxes grouped into visual lines: [{y, labels[]}], top → bottom. */
async function runLines() {
  const boxes = await page.locator('.cpdf__textedit-run').evaluateAll((els) =>
    els.map((el) => { const r = el.getBoundingClientRect(); return { label: el.getAttribute('aria-label').replace(/^Edit text: /, ''), x: r.left, y: r.top + r.height / 2 }; }));
  boxes.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const b of boxes) {
    const l = lines.find((x) => Math.abs(x.y - b.y) < 6);
    if (l) l.labels.push(b.label); else lines.push({ y: b.y, labels: [b.label] });
  }
  for (const l of lines) l.labels.sort();
  return lines;
}

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/grouping.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 60000 });
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.waitForTimeout(300);
  await tool(page, /^Quick text edits/);
  await page.locator('.cpdf__textedit-run').first().waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(500);

  const lines = await runLines();
  for (const l of lines) console.log(`  line @${Math.round(l.y)}: ${l.labels.length} run(s) — ${JSON.stringify(l.labels)}`);
  const lineOf = (label) => lines.find((l) => l.labels.includes(label));
  const expectLine = (labels, what) => {
    const l = lineOf(labels[0]);
    assert(!!l && JSON.stringify(l.labels) === JSON.stringify([...labels].sort()), `${what}: ${labels.length} run(s) ${JSON.stringify(labels)}`);
  };
  expectLine(['Section 2', 'Page 4'], 'big-gap phrases split');
  expectLine(['Widget', 'Qty 3', '$40.00'], '3-column table row split into cells');
  expectLine(['Introduction', '17'], 'heading + right-aligned page number split');
  expectLine(['First item'], 'symbol-font bullet is not merged into the item (and not offered for editing)');
  expectLine(['Second item'], 'second bullet item');
  expectLine(['The justified line keeps its words together'], 'justified line stays ONE run');
  expectLine(['Total', '$1,234'], 'different font sizes on one baseline split');
  expectLine(['Plain words stay one run'], 'normal word spacing stays one run');
  assert(!lines.some((l) => l.labels.some((x) => /^G$|●/.test(x))), 'no editable run for the ZapfDingbats bullet glyph');

  // Edit ONE phrase; its neighbour on the same baseline must be untouched.
  await page.getByRole('button', { name: 'Edit text: Section 2', exact: true }).click();
  const input = page.locator('.cpdf__textedit-input');
  await input.waitFor({ state: 'visible', timeout: 5000 });
  assert(((await input.textContent()) || '').trim() === 'Section 2', 'the edit box holds only "Section 2" (not the whole baseline)');
  await input.fill('Chapter 9');
  await input.press('Enter');
  await page.getByRole('button', { name: 'Edit text: Chapter 9', exact: true }).waitFor({ state: 'visible', timeout: 20000 });
  assert(await page.getByRole('button', { name: 'Edit text: Page 4', exact: true }).count() === 1, 'neighbour "Page 4" is still its own run after the edit');

  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.keyboard.press('Meta+s'),
  ]);
  const out = '/tmp/ui-textedit-grouping.pdf';
  await dl.saveAs(out);
  const s = spans(out);
  const find = (t) => s.find((x) => x.text.trim() === t);
  const page4 = find('Page 4');
  const chap = find('Chapter 9');
  console.log('  saved spans:', JSON.stringify(s.map((x) => [x.text, Math.round(x.x0), Math.round(x.origin[1])])));
  assert(!!chap && Math.abs(chap.x0 - 72) < 2, 'edited phrase "Chapter 9" is in the saved PDF at its original x');
  assert(!s.some((x) => /Section 2/.test(x.text)), 'old text "Section 2" is gone');
  assert(!!page4 && Math.abs(page4.x0 - 200) < 2 && Math.abs(page4.origin[1] - chap.origin[1]) < 1, 'neighbour "Page 4" unchanged and in place (x=200, same baseline)');
  assert(!s.some((x) => /Chapter 9\s*Page 4|Section 2\s*Page 4/.test(x.text)), 'the two phrases were NOT merged into one line');
  assert(!!find('Qty 3') && !!find('$40.00'), 'other lines untouched');
  assert(errors.length === 0, `no page errors (${errors.length}) ${errors.join(' | ')}`);
} catch (e) {
  console.log('DRIVER ERROR:', e.message);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
