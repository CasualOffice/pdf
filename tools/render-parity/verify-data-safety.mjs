// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E: data-loss + robustness fixes (audit BUG-1/3/13/15, SEC-5).
//
//  1. BUG-3  solo comment threads survive an in-place reload (adding a bookmark)
//            and mark the document unsaved.
//  2. BUG-1  a failed Download keeps the unsaved dot + recovery and shows a plain
//            error with Retry; Retry downloads and only THEN clears the dot.
//     BUG-3  the downloaded file carries the thread as a PDF /Text comment and
//            the reply as a /Text with /IRT.
//  3. BUG-13 recovery is per tab: a second tab doesn't get the first tab's live
//            work; once the first tab is gone, its snapshot is offered by name.
//  4. BUG-15 a PDF with a malformed mailto: link doesn't crash the editor.
//  5. SEC-5  `?collab=` to an unknown server asks first (host named) and opens
//            no WebSocket until the user agrees.
//
//   node tools/render-parity/verify-data-safety.mjs
//
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString, PDFRef } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

// A PDF whose only link is a malformed mailto: (a bad percent-escape).
async function badLinkPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText('Contact us (malformed link)', { x: 72, y: 700, size: 18 });
  const ctx = doc.context;
  const link = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [72, 690, 340, 720], Border: [0, 0, 0],
    A: ctx.obj({ S: 'URI', URI: PDFString.of('mailto:%E0%A4%A?subject=%zz') }),
  }));
  page.node.addAnnot(link);
  return doc.save();
}
const BAD = await badLinkPdf();

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/badlink.pdf') { res.setHeader('Content-Type', 'application/pdf'); res.end(Buffer.from(BAD)); return; }
    if (p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    let b;
    try { b = await readFile(join(root, rel)); } catch { b = await readFile(join(fixtures, rel.replace(/^\/+/, ''))); }
    res.setHeader('Content-Type', MIME[extname(rel)] || 'application/octet-stream');
    res.end(b);
  } catch { res.statusCode = 404; res.end('nf'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const poll = async (fn, ok, ms = 8000) => {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) { v = await fn(); if (ok(v)) return v; await new Promise((r) => setTimeout(r, 150)); }
  return v;
};
const errors = [];
const watch = (page) => page.on('pageerror', (e) => { errors.push(String(e)); console.log('PAGEERROR', String(e)); });
const waitDoc = (page) => page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
const dirtyDot = (page) => page.locator('.appbar__dirty').count();
const postComment = async (page, text, reply) => {
  const input = page.locator('[data-testid=comment-new-input]');
  await input.waitFor({ state: 'visible', timeout: 5000 });
  await input.fill(text);
  await page.locator('[data-testid=comment-submit]').click();
  await page.locator('[data-testid=comment-thread]').first().waitFor();
  if (reply) {
    const r = page.locator('[data-testid=comment-reply-input]').first();
    await r.fill(reply);
    await r.press('Enter');
  }
};
const bodies = (page) => page.locator('[data-testid=comment-body]').allTextContents();

try {
  // ── 1 + 2: comments survive an in-place reload; Download failure is safe ──
  {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 900 } });
    const page = await ctx.newPage();
    watch(page);
    await page.goto(`${base}/?src=%2Fsample.pdf`, { waitUntil: 'domcontentloaded' });
    await waitDoc(page);
    await page.getByRole('radio', { name: 'Edit mode' }).click();
    await page.locator('[aria-label="Comments & annotations"]').click();
    await postComment(page, 'Check the totals here', 'Done — fixed');
    await page.waitForTimeout(300);
    assert((await dirtyDot(page)) === 1, 'a comment marks the document unsaved');

    // An in-place reload: add a bookmark (pdf-lib rewrite → openDocumentBuffer).
    await page.getByRole('button', { name: 'Bookmarks', exact: true }).click();
    const bm = page.locator('.cpdf__bm');
    await bm.getByRole('button', { name: 'Add bookmark' }).click();
    const name = bm.getByLabel('Bookmark name');
    await name.waitFor();
    await name.fill('Intro');
    await name.press('Enter');
    await bm.locator('[role="treeitem"]').first().waitFor();
    await page.waitForTimeout(800);
    await page.locator('[aria-label="Comments & annotations"]').click();
    const after = await poll(() => bodies(page), (b) => b.length >= 2, 4000);
    assert(after.some((b) => /Check the totals/.test(b)) && after.some((b) => /fixed/.test(b)), `the thread survives the bookmark reload (${JSON.stringify(after)})`);

    // Download fails (the browser refuses the blob) → nothing is lost.
    await page.waitForTimeout(3000); // let autosave snapshot
    await page.evaluate(() => { window.__realCOU = URL.createObjectURL; URL.createObjectURL = () => { throw new Error('quota'); }; });
    await page.getByRole('button', { name: /Download changes/ }).first().click();
    const err = page.getByTestId('download-failed');
    await err.waitFor({ state: 'visible', timeout: 10000 });
    assert(/still here/.test(await err.textContent()), 'a failed download says so plainly');
    assert((await dirtyDot(page)) === 1, 'the unsaved dot stays after a failed download');
    const snaps = await page.evaluate(() => new Promise((res) => {
      const r = indexedDB.open('casual-pdf', 1);
      r.onsuccess = () => { const q = r.result.transaction('recovery').objectStore('recovery').count(); q.onsuccess = () => res(q.result); };
      r.onerror = () => res(-1);
    }));
    assert(snaps >= 1, `the recovery snapshot is kept after a failed download (${snaps})`);
    await page.evaluate(() => { URL.createObjectURL = window.__realCOU; });
    const dlP = page.waitForEvent('download', { timeout: 15000 });
    await page.getByTestId('download-failed-action').click();
    const dl = await dlP;
    const bytes = await readFile(await dl.path());
    await poll(() => dirtyDot(page), (n) => n === 0, 4000);
    assert((await dirtyDot(page)) === 0, 'Retry downloads and only then clears the unsaved dot');

    // The thread is IN the file: /Text root with /Popup, reply with /IRT.
    const doc = await PDFDocument.load(bytes);
    const texts = [];
    for (const pg of doc.getPages()) {
      const arr = pg.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      for (let i = 0; i < (arr?.size() ?? 0); i++) {
        const d = doc.context.lookup(arr.get(i), PDFDict);
        if (d.get(PDFName.of('Subtype'))?.toString() === '/Text') texts.push(d);
      }
    }
    const txt = (d, k) => { const v = d.get(PDFName.of(k)); return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : ''; };
    const root = texts.find((d) => txt(d, 'Contents') === 'Check the totals here');
    const reply = texts.find((d) => txt(d, 'Contents') === 'Done — fixed');
    assert(!!root && root.get(PDFName.of('Popup')) instanceof PDFRef, 'the downloaded PDF has the thread as a /Text comment with a /Popup');
    assert(!!reply && reply.get(PDFName.of('IRT')) instanceof PDFRef, 'and the reply as a /Text with /IRT');
    await ctx.close();
  }

  // ── 3: recovery per tab ──
  {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 } });
    const a = await ctx.newPage();
    watch(a);
    await a.goto(`${base}/?src=%2Fsample.pdf`, { waitUntil: 'domcontentloaded' });
    await waitDoc(a);
    await a.getByRole('radio', { name: 'Edit mode' }).click();
    await a.locator('[aria-label="Comments & annotations"]').click();
    await postComment(a, 'Tab A work');
    await a.waitForTimeout(4000); // autosave
    const b = await ctx.newPage();
    watch(b);
    await b.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await b.waitForTimeout(2500);
    assert((await b.locator('.recoverybar', { hasText: 'previous session' }).count()) === 0, 'another tab is NOT offered tab A’s live (still open) work');
    await a.close();
    await b.waitForTimeout(500);
    const c = await ctx.newPage();
    watch(c);
    await c.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    const bar = c.locator('.recoverybar', { hasText: 'previous session' });
    await bar.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    assert((await bar.count()) === 1, 'once tab A is closed, its unsaved work is offered');
    assert(/sample/.test((await c.getByTestId('recovery-file').textContent().catch(() => '')) || ''), 'the restore banner names the file');
    await ctx.close();
  }

  // ── 4: a malformed mailto: link doesn't crash ──
  {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 } });
    const page = await ctx.newPage();
    const before = errors.length;
    watch(page);
    await page.goto(`${base}/?src=%2Fbadlink.pdf`, { waitUntil: 'domcontentloaded' });
    await waitDoc(page);
    await page.getByRole('radio', { name: 'Edit mode' }).click();
    const pg = page.locator('.cpdf__page').first();
    const box = await pg.boundingBox();
    const s = box.width / 612;
    const at = { x: box.x + 150 * s, y: box.y + (792 - 705) * s };
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(400);
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(500);
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    assert((await page.locator('.cpdf__viewport').count()) === 1, 'the editor is still there after hovering / selecting / right-clicking the bad link');
    assert((await page.getByTestId('viewer-crash').count()) === 0, 'no crash fallback needed');
    assert(errors.length === before, `no uncaught errors (${errors.slice(before).join(' | ')})`);
    await ctx.close();
  }

  // ── 5: ?collab= to an unknown server asks first ──
  {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 } });
    const page = await ctx.newPage();
    watch(page);
    const sockets = [];
    page.on('websocket', (ws) => sockets.push(ws.url()));
    await page.goto(`${base}/?src=%2Fsample.pdf&collab=${encodeURIComponent('wss://evil.invalid')}&room=x`, { waitUntil: 'domcontentloaded' });
    await waitDoc(page);
    const ask = page.getByTestId('collab-confirm');
    await ask.waitFor({ state: 'visible', timeout: 5000 });
    assert((await page.getByTestId('collab-host').textContent()) === 'evil.invalid', 'the confirm names the server host');
    await page.waitForTimeout(1500);
    assert(!sockets.some((u) => u.includes('evil.invalid')), 'no WebSocket opens before the user agrees');
    await ask.getByRole('button', { name: 'Don’t join' }).click();
    assert((await ask.count()) === 0 && !/collab=/.test(page.url()), 'declining drops the session from the link');
    await ctx.close();
  }
} catch (e) {
  console.log('FAIL: unexpected error', e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nFAILED' : '\nALL PASS');
process.exit(failed ? 1 : 0);
