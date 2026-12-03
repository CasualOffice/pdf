// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Redaction leak gate (audit SEC-1 / FUN-25 / BUG-5 / FUN-41). Marks regions of
// fixtures/redact-leaks.pdf (see make-redact-leaks-fixture.mjs) that hold text
// over an IMAGE, sticky + free-text COMMENTS, a FILLED FORM FIELD, text drawn
// through a FORM XOBJECT and a HIGHLIGHT whose comment quotes the text; applies
// in BOTH modes ("Remove text" and "Flatten pages"), downloads, and asserts with
// PyMuPDF + a raw scan of every decoded stream/string that nothing marked is
// left in the file — while the document structure survives: bookmarks,
// the attachment, the untouched form field, the public link.
//
//   node tools/render-parity/verify-redact-leaks.mjs
//
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { toolPanel } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    let b;
    try { b = await readFile(join(root, rel)); } catch { b = await readFile(join(fixtures, rel.replace(/^\/+/, ''))); }
    res.setHeader('Content-Type', MIME[extname(rel)] || 'application/octet-stream');
    res.end(b);
  } catch { res.statusCode = 404; res.end('nf'); }
});
const PORT = 8198;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };

const W = 612, H = 792;
const frac = (x0, y0, x1, y1) => ({ x: x0 / W, y: (H - y1) / H, w: (x1 - x0) / W, h: (y1 - y0) / H });
// Keep in sync with make-redact-leaks-fixture.mjs.
const MARKS = [
  { pageIndex: 0, ...frac(60, 410, 420, 630) },
  { pageIndex: 1, ...frac(60, 580, 300, 630) },
  { pageIndex: 2, ...frac(60, 590, 300, 625) },
];
const SECRETS = ['SECRET-SSN', '123-45-6789', 'NOTE-SECRET', 'FIELD-SECRET', 'XOBJ-SECRET', 'HIGHLIGHT-SECRET'];

const INSPECT = String.raw`
import fitz, json, sys, zlib, re
d = fitz.open(sys.argv[1])
out = {"pages": [], "toc": [t[1] for t in d.get_toc()], "files": d.embfile_names(), "title": d.metadata.get("title") or "", "raw": ""}
for p in d:
    out["pages"].append({
        "text": p.get_text(),
        "annots": [[a.type[1], a.info.get("content", "")] for a in p.annots()],
        "widgets": [[w.field_name, w.field_value] for w in p.widgets()],
        "links": [l.get("uri", "") for l in p.get_links()],
        "images": [[i["width"], i["height"]] for i in p.get_image_info()],
    })
# Every object, decoded: strings + streams (catches orphaned / unreferenced data).
raw = []
for x in range(1, d.xref_length()):
    try:
        raw.append(d.xref_object(x, compressed=False))
        if d.xref_is_stream(x):
            raw.append(d.xref_stream(x).decode("latin-1"))
    except Exception:
        pass
out["raw"] = "\n".join(raw)
print(json.dumps(out))
`;
const inspect = (file) => JSON.parse(execFileSync('python3', ['-c', INSPECT, file], { maxBuffer: 256 * 1024 * 1024 }).toString());

async function run(mode, outFile) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.text().includes('[redact]')) console.log('CONSOLE', m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/?src=%2Fredact-leaks.pdf`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForTimeout(800);
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.waitForTimeout(300);
  await toolPanel(page, 'redact');
  await page.waitForTimeout(300);
  for (const m of MARKS) {
    const el = page.locator('.cpdf__page').nth(m.pageIndex);
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    const box = await el.boundingBox();
    await page.mouse.move(box.x + box.width * m.x, box.y + box.height * m.y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * (m.x + m.w), box.y + box.height * (m.y + m.h), { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(200);
  }
  await page.getByRole('button', { name: 'Apply redactions' }).click();
  await page.waitForTimeout(300);
  if (mode === 'flatten') {
    await page.locator('[data-testid=redact-mode-flatten]').click();
    await page.waitForTimeout(200);
  }
  await page.getByRole('button', { name: mode === 'text' ? 'Remove text & redact' : 'Flatten & redact' }).click();
  await page.waitForTimeout(6000);
  const err = await page.locator('.cpdf__placebanner--redact, .cpdf__toast').allTextContents();
  if (err.join('').trim()) console.log('UI error:', err.join(' | '));
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.keyboard.press('Meta+s')]);
  await dl.saveAs(outFile);
  assert(errors.length === 0, `${mode}: no page errors (${errors.join('; ')})`);
  await page.close();
  return inspect(outFile);
}

try {
  for (const mode of ['text', 'flatten']) {
    const r = await run(mode, `/tmp/redact-leaks-${mode}.pdf`);
    const all = JSON.stringify(r.pages);
    for (const s of SECRETS) {
      assert(!all.includes(s), `${mode}: "${s}" is not visible anywhere (text, comments, fields, links)`);
      assert(!r.raw.includes(s), `${mode}: "${s}" is not in ANY object or decoded stream of the file`);
    }
    assert(!r.title.includes('123-45-6789'), `${mode}: document title scrubbed`);
    assert(!r.pages[0].images.some(([w, h]) => w === 37 && h === 23), `${mode}: the image under the mark is gone from the page`);
    assert(!/37\b[^]*\/Height 23|\/Width 37/.test(r.raw), `${mode}: the image under the mark is gone from the file`);
    assert(r.pages[0].annots.every(([t]) => t === 'Widget'), `${mode}: comments under the mark removed`);
    assert(!r.pages[2].annots.some(([t]) => t === 'Highlight'), `${mode}: the highlight over the redacted text removed`);
    // Structure survives (BUG-5).
    assert(r.toc.includes('Chapter one') && r.toc.length === 2, `${mode}: bookmarks kept (${JSON.stringify(r.toc)})`);
    assert(r.files.includes('notes.txt'), `${mode}: attachment kept`);
    assert(r.pages[0].widgets.some(([n, v]) => n === 'keep' && v === 'KEEP-FIELD'), `${mode}: the form field outside the mark still works`);
    assert(!r.pages[0].widgets.some(([n]) => n === 'ssn'), `${mode}: the form field under the mark is removed`);
    assert(r.pages[2].links.includes('https://example.com/public'), `${mode}: an unrelated link is kept`);
    if (mode === 'text') {
      assert(r.pages[1].text.includes('XOBJ-PUBLIC'), 'text: XObject page keeps its other text (surgical, not flattened)');
      assert(r.pages[2].text.includes('ANNOT-PAGE-PUBLIC'), 'text: highlight page keeps its other text (surgical, not flattened)');
    }
  }
} catch (e) {
  console.log('FAIL: exception', String(e));
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
process.exit(failed ? 1 : 0);
