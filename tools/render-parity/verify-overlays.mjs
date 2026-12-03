// E2E: floating bars / menus / banners and view rotation behave (UX audit
// families A, B, I). One placement mechanism (packages/pdf-sdk/src/ui/floating.ts)
// drives the annotation object bar and the split-button menus; task banners dock
// above the page area; <Rotate> turns each page with its slot.
//
// Asserts:
//  - the annotation object bar is CLICKABLE (hit-test lands on the swatch), there
//    is exactly ONE for the selection (none after Esc, one after creating another
//    annotation), and it stays inside the visible page area near the bottom;
//  - a split-button menu opens BELOW its trigger;
//  - rotate: pages turn with their slots (landscape bitmaps), no overlap, also in
//    a two-page spread after rotating, and drawing on a rotated page lands under
//    the pointer;
//  - ⌘/Ctrl = and 0 zoom the document; the zoom popover closes on Esc;
//  - a Find match lands with margin (not at the top edge);
//  - a new text box is not red and grows to fit what was typed;
//  - the "looks scanned" offer docks above the pages, and does NOT fire on a form.
//
// Usage: node tools/render-parity/verify-overlays.mjs  (after `pnpm build:web`)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { tool, appMenu } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/fx/')) { res.setHeader('Content-Type', 'application/pdf'); return res.end(await readFile(join(here, 'fixtures', p.slice(4).replace(/[/\\]/g, '')))); }
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const open = async (f) => {
  await page.goto(`http://127.0.0.1:${port}/?src=/fx/${f}`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(600);
};
const vpBox = () => page.locator('.cpdf__viewport').boundingBox();
const zoomPct = async () => parseInt((await page.locator('.cpdf__zoomlabel').textContent()) ?? '0', 10);
const drag = async (x0, y0, x1, y1) => {
  await page.mouse.move(x0, y0); await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(350);
};
const overlaps = (boxes) => {
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) return true;
  }
  return false;
};
const pageBoxes = () => page.evaluate(() => [...document.querySelectorAll('.cpdf__page[data-page-index]')].map((el) => {
  const r = el.getBoundingClientRect(); const img = el.querySelector('img')?.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, imgW: img?.width ?? 0, imgH: img?.height ?? 0 };
}));

try {
  // ── A. Object bar ───────────────────────────────────────────────────────
  await open('multi.pdf');
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.keyboard.press('r');
  const p0 = await page.locator('.cpdf__page').first().boundingBox();
  await drag(p0.x + 100, p0.y + 200, p0.x + 250, p0.y + 300);
  assert(await page.locator('.cpdf__objbar').count() === 1, 'one object bar for the new rectangle');
  const sw = await page.locator('.cpdf__objbar-swatch').nth(4).boundingBox();
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className ?? '', [sw.x + sw.width / 2, sw.y + sw.height / 2]);
  assert(String(hit).includes('cpdf__objbar-swatch'), `object bar is clickable (hit-test: ${hit})`);
  await page.locator('.cpdf__objbar-swatch').nth(4).click();
  assert(await page.locator('.cpdf__objbar').count() === 1, 'clicking a swatch keeps the selection + its bar');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert(await page.locator('.cpdf__objbar').count() === 0, 'Esc (deselect) removes the bar — no orphans');

  // A new text box: one bar (not two), not red, grows to fit the text.
  await page.keyboard.press('t');
  await page.mouse.click(p0.x + 300, p0.y + 500);
  await page.waitForTimeout(300);
  await page.keyboard.type('Hello this is a much wider text box content');
  await page.waitForTimeout(150);
  const tbColor = await page.evaluate(() => { const s = document.querySelector('.cpdf__page span[contenteditable="true"]'); return s ? getComputedStyle(s).color : ''; });
  assert(tbColor && !/rgb\(228, 66, 52\)/.test(tbColor), `text box colour is the text colour, not red (${tbColor})`);
  await page.mouse.click(p0.x + 560, p0.y + 700); // commit (click empty page)
  await page.waitForTimeout(500);
  const grown = await page.evaluate(() => {
    const anno = [...document.querySelectorAll('.cpdf__page span')].find((s) => s.textContent === 'Hello this is a much wider text box content');
    if (!anno) return null;
    const box = anno.parentElement.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(anno);
    return { box: box.width, text: range.getBoundingClientRect().width };
  });
  assert(grown && grown.box + 1 >= grown.text, `text box grew to fit its text (${JSON.stringify(grown)})`);
  assert(await page.locator('.cpdf__objbar').count() <= 1, 'never more than one object bar');

  // Near the bottom of the visible area: the bar flips above, stays inside.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Rectangle \(R\)$/ }).click();
  const vp = await vpBox();
  await drag(p0.x + 120, vp.y + vp.height - 60, p0.x + 260, vp.y + vp.height - 20);
  const bar = await page.locator('.cpdf__objbar').boundingBox();
  assert(bar && bar.y >= vp.y && bar.y + bar.height <= vp.y + vp.height, `bar inside the page area, not under the status bar (bar ${bar && Math.round(bar.y + bar.height)} ≤ ${Math.round(vp.y + vp.height)})`);
  await page.keyboard.press('Escape');

  // ── A. Quick-tool flyout opens beside its trigger (Acrobat), inside the window ─
  const chev = page.getByRole('button', { name: 'Draw and shapes options' });
  await chev.click();
  const menu = await page.locator('.cpdf__menu').boundingBox();
  const trig = await chev.boundingBox();
  assert(menu && menu.x >= trig.x + trig.width - 1 && menu.y + menu.height <= 900.5, `flyout opens to the right of its trigger, on screen (menu x ${menu && Math.round(menu.x)} ≥ ${Math.round(trig.x + trig.width)})`);
  await page.keyboard.press('Escape');

  // ── A. Find lands the match with margin ─────────────────────────────────
  await page.getByRole('radio', { name: 'View mode' }).click();
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: 'Find in document' }).fill('Common line');
  await page.waitForTimeout(700);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  const vpF = await vpBox();
  const matchTop = await page.evaluate(([t, b]) => {
    const hs = [...document.querySelectorAll('.cpdf__viewport [style*="background"]')].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 5 && r.width < 400 && r.height < 40 && r.top >= t - 5 && r.bottom <= b);
    return hs.length ? Math.min(...hs.map((r) => r.top)) : null;
  }, [vpF.y, vpF.y + vpF.height]);
  assert(matchTop !== null && matchTop - vpF.y > vpF.height * 0.15, `find match has reading margin (${matchTop && Math.round(matchTop - vpF.y)}px from top)`);
  // UXD-10: the find bar docks above the pages — never over the header/title.
  const findBox = await page.locator('.cpdf__search').boundingBox();
  const headBox = await page.locator('.cpdf__head').boundingBox();
  assert(findBox && headBox && findBox.y >= headBox.y + headBox.height - 1 && findBox.y + findBox.height <= vpF.y + 1, `find bar docked between the header and the pages (find y ${findBox && Math.round(findBox.y)}, header bottom ${Math.round(headBox.y + headBox.height)})`);
  // UXD-14: the quick-tools column sits beside the scroller, not over the page.
  const qt = await page.locator('.cpdf__qtools').boundingBox();
  assert(qt && qt.x + qt.width <= vpF.x + 1, `quick tools docked beside the pages (tools right ${qt && Math.round(qt.x + qt.width)} ≤ pages left ${Math.round(vpF.x)})`);
  await page.keyboard.press('Escape');

  // ── B. ⌘/Ctrl = / 0 zoom the document; zoom popover Esc ──────────────────
  await page.locator('.cpdf__viewport').focus();
  const z0 = await zoomPct();
  await page.keyboard.press('Control+Equal');
  await page.waitForTimeout(300);
  const z1 = await zoomPct();
  assert(z1 > z0, `Ctrl+= zooms the document (${z0}% → ${z1}%)`);
  await page.keyboard.press('Control+0');
  await page.waitForTimeout(300);
  assert(await zoomPct() === 100, 'Ctrl+0 resets the document to 100%');
  await page.locator('.cpdf__zoomlabel').click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  assert(await page.locator('.cpdf__zoompop').count() === 0, 'zoom popover closes on Esc');

  // ── B. Rotate + spread ──────────────────────────────────────────────────
  await page.getByRole('button', { name: 'Rotate', exact: true }).click();
  await page.waitForTimeout(600);
  let boxes = await pageBoxes();
  assert(boxes.length > 0 && boxes.every((b) => b.imgW > b.imgH), 'rotated: page bitmaps turn landscape with their slots');
  assert(!overlaps(boxes), 'rotated: pages do not overlap');
  const vpR = await vpBox();
  assert(boxes.some((b) => b.bottom > vpR.y + 40 && b.top < vpR.y + vpR.height - 40), 'rotated: a page is in view (reading position kept)');
  await tool(page, 'Two-page spread');
  await page.waitForTimeout(600);
  boxes = await pageBoxes();
  assert(boxes.length >= 2 && !overlaps(boxes), 'rotate → spread: pages laid out without overlap');
  // Drawing on a rotated page lands under the pointer.
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.getByRole('button', { name: /^Rectangle \(R\)$/ }).click();
  // Aim at the most-visible page of the top row: a wide rotated spread row can
  // be scrolled sideways (the reading page is kept centred), so the first
  // page's centre may be off the viewport.
  const rowBoxes = (await pageBoxes()).filter((b) => b.top < vpR.y + vpR.height / 2);
  const shown = (b) => Math.max(0, Math.min(b.right, vpR.x + vpR.width) - Math.max(b.left, vpR.x));
  const best = rowBoxes.sort((a, b) => shown(b) - shown(a))[0];
  const pr = { x: Math.max(best.left, vpR.x), y: best.top, width: shown(best) };
  const cx = pr.x + pr.width * 0.5, cy = Math.max(pr.y, vpR.y) + 120;
  await drag(cx - 40, cy - 25, cx + 40, cy + 25);
  const ob = await page.locator('.cpdf__objbar').boundingBox();
  assert(ob && Math.abs(ob.x + ob.width / 2 - cx) < 30, `rotated page: the drawn shape lands under the pointer (bar centre ${ob && Math.round(ob.x + ob.width / 2)} vs ${Math.round(cx)})`);

  // ── A. Scanned-doc offer: docked; never on a form ────────────────────────
  await open('form.pdf');
  await page.waitForTimeout(2000);
  assert(await page.locator('.cpdf__ocrbar').count() === 0, 'form.pdf (fields, no scan image) gets no "looks scanned" offer');
  await open('scanned.pdf');
  await page.locator('.cpdf__ocrbar').waitFor({ timeout: 8000 });
  const ocrBar = await page.locator('.cpdf__ocrbar').boundingBox();
  const vpS = await vpBox();
  assert(ocrBar.y + ocrBar.height <= vpS.y + 1, 'scanned offer is docked above the pages (does not cover them)');
} catch (e) {
  failed = true;
  console.log('FAIL: threw', e.message);
}
if (errors.length) { console.log('page errors:', errors); }
await browser.close();
server.close();
console.log(failed ? '\nverify-overlays: FAILED' : '\nverify-overlays: all passed');
process.exit(failed ? 1 : 0);
