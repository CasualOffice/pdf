// E2E: Links + the Bookmarks editor (Acrobat "Add/Edit link", "Bookmarks").
//  Links — the Edit panel's link tool: drag an area → dialog → web address
//  (validated: a bad address is refused with an inline error) → link added;
//  page context menu "Add link here…" → Page 3, whole page; hover shows the
//  destination; right-click a link → Link menu (Open / Edit link… / Remove);
//  in View mode a page link jumps and a web link only ASKS (toast) — nothing
//  opens by itself.
//  Bookmarks — Add bookmark (named inline) on pages 1-3, nest with Alt+→,
//  rename (F2), delete + Undo (one undo step), drag to reorder, keyboard tree.
//  The DOWNLOADED file is checked with PyMuPDF: page.get_links() has the URI
//  link and the GoTo-page-3 link; doc.get_toc() is the 3-level outline.
// Set SHOTS=<dir> to save screenshots (links-*.png).
//
// Usage: node tools/render-parity/verify-links-bookmarks.mjs
import { createServer } from 'node:http';
import { readFile, mkdtemp, mkdir } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { toolPanel } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = 8271;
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
const shots = process.env.SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `links-${name}.png`) }); };
const PY = `
import fitz, json, sys
d = fitz.open(sys.argv[1])
def goto_page(l):
    # Resolve the link's /A /GoTo /D in the raw file (PDFium writes the
    # destination array as an indirect object, which MuPDF reports as kind 4).
    a = d.xref_get_key(l['xref'], 'A')
    if a[0] != 'xref': return None
    ax = int(a[1].split()[0])
    if d.xref_get_key(ax, 'S')[1] != '/GoTo': return None
    dd = d.xref_get_key(ax, 'D')
    arr = d.xref_object(int(dd[1].split()[0])) if dd[0] == 'xref' else dd[1]
    ref = int(arr.strip('[] ').split()[0])
    return [p.xref for p in d].index(ref)
links = [[{'kind': l.get('kind'), 'uri': l.get('uri'), 'page': l.get('page'), 'goto': goto_page(l)} for l in p.get_links()] for p in d]
print(json.dumps({'links': links, 'toc': d.get_toc()}))
`;

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
let popups = 0;
ctx.on('page', () => { popups += 1; });
const dir = await mkdtemp(join(tmpdir(), 'cpdf-links-'));
try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/multi.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(800);
  const menu = page.getByTestId('context-menu');
  const dialog = page.getByTestId('link-dialog');
  const page1 = async () => {
    const b = await page.locator('.cpdf__page[data-page-index="0"]').boundingBox();
    return { ...b, s: b.width / 612 };
  };
  const scrollToTop = async () => {
    await page.locator('.cpdf__viewport').evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(400);
  };
  const linksOnPage1 = () => page.evaluate(() => document.querySelectorAll('.cpdf__page[data-page-index="0"] svg line, .cpdf__page[data-page-index="0"] svg rect').length);

  await page.getByRole('radio', { name: 'Edit mode' }).click();

  // ── 1. Link tool: drag an area → web address (validated) ──
  const panel = await toolPanel(page, 'edit');
  await panel.locator('.cpdf__tp-row', { hasText: 'Add or edit link' }).click();
  await page.waitForTimeout(200);
  let b = await page1();
  await page.mouse.move(b.x + 60 * b.s, b.y + 300 * b.s);
  await page.mouse.down();
  await page.mouse.move(b.x + 260 * b.s, b.y + 322 * b.s, { steps: 8 });
  await page.mouse.up();
  await dialog.waitFor({ state: 'visible' });
  assert(true, 'drawing an area with the link tool opens the link dialog');
  assert(await dialog.getByRole('radio', { name: 'Web address' }).getAttribute('aria-checked') === 'true', 'dialog defaults to a web address');
  await dialog.getByLabel('Web address').fill('not a url');
  await dialog.getByRole('button', { name: 'Add link' }).click();
  const err = dialog.getByRole('alert');
  assert(await err.isVisible(), `an invalid address is refused with an inline error (“${await err.textContent()}”)`);
  assert(await dialog.getByLabel('Web address').getAttribute('aria-invalid') === 'true', 'the field is marked invalid');
  await dialog.getByLabel('Web address').fill('example.com/docs');
  await shot(page, 'dialog-web');
  await dialog.getByRole('button', { name: 'Add link' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.getByTestId('link-saved').first().waitFor();
  assert(/https:\/\/example\.com\/docs/.test(await page.getByTestId('link-saved').first().textContent()), 'https:// is added and the toast names the destination');

  // ── 2. Context menu "Add link here…" → page 3 ──
  await page.mouse.click(b.x + 400 * b.s, b.y + 600 * b.s); // deselect
  await page.mouse.click(b.x + 380 * b.s, b.y + 450 * b.s, { button: 'right' });
  await menu.waitFor({ state: 'visible' });
  await menu.getByRole('menuitem', { name: /^Add link here/ }).click();
  await dialog.waitFor({ state: 'visible' });
  await dialog.getByRole('radio', { name: 'Page in this file' }).click();
  await dialog.getByLabel('Page', { exact: true }).fill('3');
  await dialog.getByLabel('Show').selectOption('page');
  await shot(page, 'dialog-page');
  await dialog.getByRole('button', { name: 'Add link' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(400);

  // ── 3. Hover shows the destination; right-click → Link menu ──
  await page.mouse.click(b.x + 400 * b.s, b.y + 650 * b.s);
  await page.mouse.move(b.x + 150 * b.s, b.y + 310 * b.s);
  await page.mouse.move(b.x + 152 * b.s, b.y + 311 * b.s);
  const tip = page.getByTestId('link-tip');
  await tip.waitFor({ state: 'visible' });
  assert((await tip.textContent()).startsWith('https://example.com/docs'), `hovering a link shows where it goes (“${await tip.textContent()}”)`);
  await shot(page, 'hover');
  await page.mouse.click(b.x + 150 * b.s, b.y + 310 * b.s, { button: 'right' });
  await menu.waitFor({ state: 'visible' });
  assert((await menu.getAttribute('aria-label')) === 'Link', 'right-click on a link opens the Link menu');
  for (const name of ['Open link', 'Copy link address', 'Edit link', 'Remove link']) {
    assert((await menu.getByRole('menuitem', { name: new RegExp(`^${name}`) }).count()) > 0, `Link menu has “${name}”`);
  }
  await shot(page, 'menu');
  await menu.getByRole('menuitem', { name: /^Edit link/ }).click();
  await dialog.waitFor({ state: 'visible' });
  assert((await dialog.getByLabel('Web address').inputValue()) === 'https://example.com/docs', 'Edit link opens with the current address');
  assert((await dialog.getByRole('button', { name: 'Remove link' }).count()) === 1, 'Edit link offers Remove link');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });

  // ── 4. View mode: page link jumps; web link asks first ──
  await page.getByRole('radio', { name: 'View mode' }).click();
  await page.waitForTimeout(400);
  b = await page1();
  await page.mouse.click(b.x + 440 * b.s, b.y + 460 * b.s);
  await page.waitForTimeout(1200);
  const p3top = await page.evaluate(() => {
    const vp = document.querySelector('.cpdf__viewport').getBoundingClientRect();
    const r = document.querySelector('.cpdf__page[data-page-index="2"]')?.getBoundingClientRect();
    return r ? r.top - vp.top : null;
  });
  assert(p3top != null && Math.abs(p3top) < 200, `clicking the page link in View jumps to page 3 (page 3 top at ${p3top?.toFixed(0)}px)`);
  await scrollToTop();
  b = await page1();
  await page.mouse.click(b.x + 150 * b.s, b.y + 310 * b.s);
  const ask = page.getByTestId('link-confirm');
  await ask.waitFor({ state: 'visible' });
  assert(/example\.com\/docs/.test(await ask.textContent()), `a web link asks before opening (“${await ask.textContent()}”)`);
  await page.waitForTimeout(400);
  assert(popups === 0, 'nothing opened by itself');
  await shot(page, 'confirm');

  // ── 5. Bookmarks: add three, nest them, rename, delete + undo ──
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.getByRole('button', { name: 'Bookmarks', exact: true }).click();
  const bm = page.locator('.cpdf__bm');
  await bm.waitFor();
  await bm.getByText('No bookmarks').waitFor();
  assert(await bm.getByRole('button', { name: 'Add bookmark' }).isEnabled(), 'empty state explains bookmarks; Add bookmark is ready');
  const rows = bm.locator('[role="treeitem"]');
  const addBookmark = async (title, pageNo) => {
    await page.locator('.cpdf__viewport').evaluate((el, n) => {
      const p = document.querySelector(`.cpdf__page[data-page-index="${n - 1}"]`);
      el.scrollTop += p.getBoundingClientRect().top - el.getBoundingClientRect().top;
    }, pageNo);
    await page.waitForTimeout(500);
    const before = await rows.count();
    await bm.getByRole('button', { name: 'Add bookmark' }).click();
    const input = bm.getByLabel('Bookmark name');
    await input.waitFor();
    assert((await input.inputValue()) === `Page ${pageNo}`, `a new bookmark is named after the current page (“${await input.inputValue()}”)`);
    await input.fill(title);
    await input.press('Enter');
    await bm.locator('[role="tree"]:not([aria-busy])').waitFor();
    await page.waitForTimeout(300);
    assert((await rows.count()) === before + 1, `“${title}” added`);
  };
  const waitIdle = async () => { await bm.locator('[role="tree"]:not([aria-busy])').waitFor(); await page.waitForTimeout(300); };
  await addBookmark('Chapter One', 1);
  await addBookmark('Section 1.1', 2);
  await rows.filter({ hasText: 'Section 1.1' }).focus();
  await page.keyboard.press('Alt+ArrowRight');
  await waitIdle();
  assert((await rows.filter({ hasText: 'Section 1.1' }).getAttribute('aria-level')) === '2', 'Alt+→ nests Section 1.1 under Chapter One');
  await addBookmark('Detail', 3);
  await page.keyboard.press('Alt+ArrowRight');
  await waitIdle();
  assert((await rows.filter({ hasText: 'Detail' }).getAttribute('aria-level')) === '3', 'Alt+→ nests Detail under Section 1.1 (3 levels)');
  // Rename with F2.
  await rows.filter({ hasText: 'Detail' }).focus();
  await page.keyboard.press('F2');
  await bm.getByLabel('Bookmark name').fill('Detail 1.1.1');
  await page.keyboard.press('Enter');
  await waitIdle();
  assert((await rows.filter({ hasText: 'Detail 1.1.1' }).count()) === 1, 'F2 renames inline');
  // Delete, then Undo brings it back (one undo step).
  await rows.filter({ hasText: 'Chapter One' }).focus();
  await page.keyboard.press('Delete');
  await bm.getByText('No bookmarks').waitFor();
  assert((await rows.count()) === 0, 'Delete removes the bookmark with its children');
  await page.getByRole('button', { name: /^Undo/ }).first().click();
  await page.waitForTimeout(1500);
  assert((await rows.count()) === 3, `Undo restores the deleted bookmarks (${await rows.count()} rows)`);
  await shot(page, 'bookmarks');
  // Clicking a bookmark goes to its page.
  await scrollToTop();
  await rows.filter({ hasText: 'Detail 1.1.1' }).click();
  await page.waitForTimeout(1000);
  const p3 = await page.evaluate(() => {
    const vp = document.querySelector('.cpdf__viewport').getBoundingClientRect();
    return document.querySelector('.cpdf__page[data-page-index="2"]').getBoundingClientRect().top - vp.top;
  });
  assert(Math.abs(p3) < 250, `clicking a bookmark goes to its page (page 3 top at ${p3.toFixed(0)}px)`);
  // Drag to reorder: a new bookmark (added after the selected Detail, level 3)
  // dropped on the top edge of Chapter One becomes the first top-level item.
  await bm.getByRole('button', { name: 'Add bookmark' }).click();
  await bm.getByLabel('Bookmark name').fill('Appendix');
  await bm.getByLabel('Bookmark name').press('Enter');
  await waitIdle();
  assert((await rows.filter({ hasText: 'Appendix' }).getAttribute('aria-level')) === '3', 'a new bookmark goes right after the selected one');
  await rows.filter({ hasText: 'Appendix' }).dragTo(rows.filter({ hasText: 'Chapter One' }), { targetPosition: { x: 40, y: 3 } });
  await waitIdle();
  assert((await rows.first().textContent()).includes('Appendix') && (await rows.filter({ hasText: 'Appendix' }).getAttribute('aria-level')) === '1', 'dragging onto the top edge of a bookmark moves it before (now first, top level)');
  // Links survive the bookmark rewrites (they're in the document now).
  await scrollToTop();
  assert((await linksOnPage1()) >= 2, 'links are still on page 1 after the bookmark edits');

  // ── 6. Download → PyMuPDF ──
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download/ }).first().click()]);
  const out = join(dir, 'out.pdf');
  await dl.saveAs(out);
  const res = JSON.parse(execFileSync('python3', ['-c', PY, out]).toString());
  console.log('links:', JSON.stringify(res.links), 'toc:', JSON.stringify(res.toc));
  const l1 = res.links[0] ?? [];
  assert(l1.some((l) => l.kind === 2 && l.uri === 'https://example.com/docs'), 'saved PDF: page 1 has the web link (URI https://example.com/docs)');
  assert(l1.some((l) => l.goto === 2 && ((l.kind === 1 && l.page === 2) || (l.kind === 4 && String(l.page) === '3'))), 'saved PDF: page 1 has the Go-to-page-3 link (/GoTo → page 3, resolved by PyMuPDF)');
  assert(JSON.stringify(res.toc) === JSON.stringify([[1, 'Appendix', 3], [1, 'Chapter One', 1], [2, 'Section 1.1', 2], [3, 'Detail 1.1.1', 3]]), 'saved PDF: outline is Appendix, then Chapter One › Section 1.1 › Detail 1.1.1 (pages 3, 1, 2, 3)');
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  failed = true;
  console.log('FAIL: threw', e);
  await shot(page, 'failure').catch(() => {});
} finally {
  await browser.close();
  server.close();
}
console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
