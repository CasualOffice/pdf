// E2E: phone / tablet + accessibility fixes (audit MOB-* / A11Y-*).
//  1. Pinch-to-zoom (real two-finger CDP touch) zooms the page and keeps the
//     point under the fingers in place; Ctrl+wheel zooms too (one wheel notch is
//     a modest step, not ×2); phones show a visible − % + zoom control.
// Set MA_SHOTS=<dir> to also save screenshots.
//
// Usage: node tools/render-parity/verify-mobile-a11y.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = Number(process.env.MA_PORT || 8379);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png' };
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
const shots = process.env.MA_SHOTS;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
const APP = `http://127.0.0.1:${port}/`;

const PHONE = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

async function open(browser, ctxOpts, file = '/fixtures/multi.pdf') {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${APP}?src=${file}`);
  await page.waitForSelector('.cpdf__page', { timeout: 30000 });
  await page.waitForTimeout(1500);
  return { ctx, page, errors };
}

/** The page under (x, y) and the fractional point on it. */
const pointAt = (page, x, y) => page.evaluate(([x, y]) => {
  for (const el of document.querySelectorAll('.cpdf__page')) {
    const r = el.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { i: el.dataset.pageIndex, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height };
  }
  return null;
}, [x, y]);
const whereIs = (page, p) => page.evaluate((p) => {
  const el = document.querySelector(`.cpdf__page[data-page-index="${p.i}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + p.fx * r.width, y: r.top + p.fy * r.height, w: r.width };
}, p);
const pageW = (page) => page.evaluate(() => document.querySelector('.cpdf__page').getBoundingClientRect().width);

async function pinch(page, s, cx, cy, from, to) {
  const pts = (d) => [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }];
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) });
  for (let k = 1; k <= 10; k++) { await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + (to - from) * k / 10) }); await page.waitForTimeout(20); }
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(900);
}

const browser = await chromium.launch({ headless: true });
try {
  // ── 1. Zoom: pinch, Ctrl+wheel, phone control ────────────────────────────
  {
    const { ctx, page, errors } = await open(browser, PHONE);
    const s = await ctx.newCDPSession(page);
    const vp = await page.locator('.cpdf__viewport').boundingBox();
    const cx = vp.x + vp.width * 0.6, cy = vp.y + vp.height * 0.45;
    const w0 = await pageW(page);
    const anchor = await pointAt(page, cx, cy);
    await pinch(page, s, cx, cy, 40, 100);
    const w1 = await pageW(page);
    assert(w1 > w0 * 1.8, `pinch-out zooms the page (${Math.round(w0)} → ${Math.round(w1)} px)`);
    const at = anchor && (await whereIs(page, anchor));
    assert(!!at && Math.hypot(at.x - cx, at.y - cy) < 40, `pinch stays anchored under the fingers (drift ${at ? Math.round(Math.hypot(at.x - cx, at.y - cy)) : '?'} px)`);
    await shot(page, 'pinch-zoomed');
    await pinch(page, s, cx, cy, 100, 40);
    const w2 = await pageW(page);
    assert(w2 < w1 * 0.6, `pinch-in zooms back out (${Math.round(w1)} → ${Math.round(w2)} px)`);

    // Visible zoom control on the phone.
    const ctl = page.getByTestId('phone-zoom');
    assert(await ctl.isVisible(), 'phone shows a zoom control');
    const box = await ctl.getByRole('button', { name: 'Zoom in' }).boundingBox();
    assert(box && box.width >= 44 && box.height >= 44, `phone zoom buttons are ≥ 44 px (${box && `${Math.round(box.width)}×${Math.round(box.height)}`})`);
    const before = await pageW(page);
    await ctl.getByRole('button', { name: 'Zoom in' }).tap();
    await page.waitForTimeout(600);
    assert((await pageW(page)) > before * 1.05, 'tapping Zoom in zooms');
    await ctl.getByRole('button', { name: /^Zoom level/ }).tap();
    await page.waitForTimeout(600);
    const fit = await pageW(page);
    assert(Math.abs(fit - w0) < 4, `tapping the percentage fits the width again (${Math.round(fit)} vs ${Math.round(w0)})`);
    assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(browser, { viewport: { width: 1440, height: 900 } });
    const vp = await page.locator('.cpdf__viewport').boundingBox();
    const x = vp.x + vp.width / 2, y = vp.y + vp.height / 2;
    const w0 = await pageW(page);
    await page.mouse.move(x, y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(80);
    await page.keyboard.up('Control');
    await page.waitForTimeout(800);
    const w1 = await pageW(page);
    assert(w1 > w0 * 1.04 && w1 < w0 * 1.5, `one Ctrl+wheel notch zooms in a modest step (${Math.round(w0)} → ${Math.round(w1)} px)`);
    await page.keyboard.down('Control');
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 100); await page.waitForTimeout(30); }
    await page.keyboard.up('Control');
    await page.waitForTimeout(800);
    const w2 = await pageW(page);
    assert(w2 < w1 * 0.95 && w2 > w0 * 0.4, `Ctrl+wheel down zooms out (${Math.round(w1)} → ${Math.round(w2)} px)`);
    await ctx.close();
  }
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? 'verify-mobile-a11y: FAILED' : 'verify-mobile-a11y: OK');
process.exit(failed ? 1 : 0);
