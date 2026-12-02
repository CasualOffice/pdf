// E2E: Acrobat-style context menus — right-click, Shift+F10 and long-press.
//  - empty page → Page menu (zoom, tools, "Add comment here"); Esc closes and
//    focus returns; the browser's own menu is suppressed only where ours shows;
//  - selected text → Copy / Highlight / … ; Highlight creates a markup;
//  - an annotation → Properties / colour / Duplicate / Delete (Undo toast);
//  - a page thumbnail → Rotate / Delete / Extract (page count changes);
//  - menus always open inside the window.
// Set CTX_SHOTS=<dir> to also save screenshots.
//
// Usage: node tools/render-parity/verify-context-menus.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = 8261;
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
const shots = process.env.CTX_SHOTS;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  await page.goto(`http://127.0.0.1:${port}/?src=/fixtures/sample.pdf`);
  await page.waitForSelector('.cpdf__page');
  await page.waitForTimeout(1200);
  const menu = page.getByTestId('context-menu');
  const pageBox = async () => page.locator('.cpdf__page').first().boundingBox();
  const inWindow = async () => {
    const b = await menu.boundingBox();
    return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= 1440.5 && b.y + b.height <= 900.5;
  };
  const annoRows = async () => {
    if (!(await page.locator('.cpdf__rightpanel[data-panel="comments"]').count())) await page.getByRole('button', { name: 'Comments & annotations' }).click();
    await page.waitForTimeout(300);
    return page.locator('.cpdf__comment-row').count();
  };

  // ── 1: empty page area (View mode) → Page menu; native menu suppressed ──
  let b = await pageBox();
  const prevented = page.evaluate(() => new Promise((r) => document.addEventListener('contextmenu', (e) => setTimeout(() => r(e.defaultPrevented)), { once: true })));
  await page.mouse.click(b.x + 450, b.y + 700, { button: 'right' });
  assert(await prevented, 'the browser menu is suppressed where ours shows');
  await menu.waitFor({ state: 'visible' });
  assert((await menu.getAttribute('aria-label')) === 'Page', 'right-click on an empty page area opens the Page menu');
  for (const name of ['Select tool', 'Pan tool', 'Add comment here', 'Add text here', 'Zoom in', 'Fit width', 'Rotate view clockwise', 'Page thumbnails']) {
    assert((await menu.getByRole('menuitem', { name: new RegExp(`^${name}`) }).or(menu.getByRole('menuitemradio', { name: new RegExp(`^${name}`) })).count()) > 0, `Page menu has “${name}”`);
  }
  assert(await inWindow(), 'the Page menu opens inside the window');
  assert(await menu.evaluate((m) => m.contains(document.activeElement)), 'focus moves into the menu');
  await shot(page, 'ctx-page-menu');
  await page.keyboard.press('Escape');
  assert((await menu.count()) === 0, 'Esc closes the menu');
  const zoomBefore = await page.locator('.cpdf__zoomlabel').textContent();
  await page.mouse.click(b.x + 450, b.y + 700, { button: 'right' });
  await menu.getByRole('menuitem', { name: /^Zoom in/ }).click();
  await page.waitForTimeout(500);
  assert((await page.locator('.cpdf__zoomlabel').textContent()) !== zoomBefore, `Zoom in from the menu zooms (${zoomBefore} → ${await page.locator('.cpdf__zoomlabel').textContent()})`);
  await page.getByRole('button', { name: 'Fit width' }).click();
  await page.getByRole('button', { name: 'Fit width' }).click();
  await page.waitForTimeout(400);

  // ── 2: near the bottom-right corner it still fits ──
  await page.mouse.click(1380, 890, { button: 'right' });
  await menu.waitFor({ state: 'visible' });
  assert(await inWindow(), 'a menu opened at the window corner is kept on screen');
  await page.keyboard.press('Escape');

  // ── 3: Shift+F10 on the focused pages opens it; Esc returns focus ──
  await page.locator('.cpdf__viewport').focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor({ state: 'visible' });
  assert(true, 'Shift+F10 opens the context menu from the keyboard');
  await page.keyboard.press('Escape');
  assert(await page.evaluate(() => document.activeElement?.classList.contains('cpdf__viewport')), 'Esc returns focus to the pages');

  // ── 4: selected text → text menu → Highlight ──
  const before = await annoRows();
  await page.getByRole('button', { name: 'Close side panel' }).click();
  await page.waitForTimeout(400);
  b = await pageBox();
  const scale = b.width / 612;
  const y = b.y + 146 * scale;
  await page.mouse.move(b.x + 42 * scale, y);
  await page.mouse.down();
  await page.mouse.move(b.x + 250 * scale, y, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.mouse.click(b.x + 120 * scale, y, { button: 'right' });
  await menu.waitFor({ state: 'visible' });
  assert((await menu.getAttribute('aria-label')) === 'Selected text', 'right-click on selected text opens the text menu');
  for (const name of ['Copy', 'Highlight', 'Underline', 'Strikethrough', 'Add comment', 'Redact', 'Search for']) {
    assert((await menu.getByRole('menuitem', { name: new RegExp(`^${name}`) }).count()) > 0, `text menu has “${name}”`);
  }
  await shot(page, 'ctx-text-menu');
  await menu.getByRole('menuitem', { name: 'Highlight', exact: true }).click();
  await page.waitForTimeout(500);
  const afterHl = await annoRows();
  assert(afterHl === before + 1, `Highlight from the menu adds a markup (${before} → ${afterHl})`);
  await page.getByRole('button', { name: 'Close side panel' }).click();
  await page.waitForTimeout(400);

  // ── 5: an annotation → annotation menu → Delete with Undo ──
  b = await pageBox();
  const s2 = b.width / 612;
  await page.mouse.click(b.x + 120 * s2, b.y + 146 * s2, { button: 'right' });
  await menu.waitFor({ state: 'visible' });
  assert((await menu.getAttribute('aria-label')) === 'Annotation', 'right-click on an annotation opens the annotation menu');
  for (const name of ['Properties', 'Copy', 'Duplicate', 'Add comment', 'Delete']) {
    assert((await menu.getByRole('menuitem', { name: new RegExp(`^${name}`) }).count()) > 0, `annotation menu has “${name}”`);
  }
  await shot(page, 'ctx-annotation-menu');
  await menu.getByRole('menuitem', { name: /^Delete/ }).click();
  await page.getByTestId('undo-delete-toast').waitFor({ state: 'visible' });
  assert(true, 'Delete shows the Undo toast');
  assert((await annoRows()) === before, 'the annotation is deleted');
  await page.getByRole('button', { name: 'Close side panel' }).click();

  // ── 6: page thumbnail menu (3-page document) ──
  await page.goto(`http://127.0.0.1:${port}/?src=/fixtures/multi.pdf`);
  await page.waitForSelector('.cpdf__page');
  await page.waitForTimeout(1200);
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.getByRole('button', { name: 'Page thumbnails' }).click();
  const thumb = page.locator('.cpdf__thumb').nth(1);
  await thumb.waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
  const tb = await thumb.boundingBox();
  await page.mouse.click(tb.x + tb.width / 2, tb.y + tb.height / 2, { button: 'right' });
  await menu.waitFor({ state: 'visible' });
  assert((await menu.getAttribute('aria-label')) === 'Page 2', 'right-click on a thumbnail opens that page’s menu');
  for (const name of ['Insert pages', 'Rotate page', 'Delete page', 'Extract page']) {
    assert((await menu.getByRole('menuitem', { name: new RegExp(`^${name}`) }).count()) > 0, `thumbnail menu has “${name}”`);
  }
  await shot(page, 'ctx-thumbnail-menu');
  await menu.getByRole('menuitem', { name: /^Delete page/ }).click();
  await page.waitForFunction(() => document.querySelector('.cpdf__pagetotal')?.textContent?.trim() === '2', null, { timeout: 8000 }).catch(() => {});
  assert((await page.locator('.cpdf__pagetotal').textContent())?.trim() === '2', 'Delete page removes it (3 → 2 pages)');

  // ── 7: read-only role → write items disabled with the reason ──
  await page.goto(`http://127.0.0.1:${port}/?src=/fixtures/multi.pdf&role=viewer`);
  await page.waitForSelector('.cpdf__page');
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'Page thumbnails' }).click();
  await page.locator('.cpdf__thumb').first().waitFor({ state: 'visible' });
  await page.waitForTimeout(300);
  await page.locator('.cpdf__thumb').first().focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor({ state: 'visible' });
  const del = menu.getByRole('menuitem', { name: /^Delete page/ });
  assert(await del.isDisabled(), 'a viewer sees Delete page disabled');
  assert(/view-only/.test((await del.textContent()) ?? ''), 'the disabled item says why');
  await page.keyboard.press('Escape');

  // ── 8: long-press on touch opens the menu ──
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const tp = await ctx.newPage();
  await tp.goto(`http://127.0.0.1:${port}/?src=/fixtures/sample.pdf`);
  await tp.waitForSelector('.cpdf__page');
  await tp.waitForTimeout(1200);
  const pb = await tp.locator('.cpdf__page').first().boundingBox();
  const vp = tp.locator('.cpdf__viewport');
  const at = { x: pb.x + pb.width / 2, y: pb.y + pb.height * 0.8 };
  await vp.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: at.x, clientY: at.y, isPrimary: true, bubbles: true });
  await tp.waitForTimeout(800);
  await vp.dispatchEvent('pointerup', { pointerType: 'touch', clientX: at.x, clientY: at.y, isPrimary: true, bubbles: true });
  const tmenu = tp.getByTestId('context-menu');
  assert((await tmenu.count()) === 1 && (await tmenu.isVisible()), 'a long-press opens the context menu on touch');
  const mb = await tmenu.boundingBox();
  assert(!!mb && mb.x >= 0 && mb.x + mb.width <= 390.5 && mb.y + mb.height <= 844.5, 'the touch menu stays on screen');
  await shot(tp, 'ctx-phone-longpress');
  await ctx.close();
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
if (failed) { console.log('verify-context-menus: FAILED'); process.exit(1); }
console.log('verify-context-menus: all checks passed');
