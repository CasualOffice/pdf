// E2E: the user's VIEW STATE survives everything that isn't a deliberate view
// change. User report: "zoom … again and again going to 100%". Many edits swap
// the document in place (openDocumentBuffer → new documentId with default view
// state) or the host remounts the viewer (onDocumentReplaced / version undo), and
// each used to reset zoom, rotation, spread, scroll direction and position.
//
// Sets a non-default view (150% zoom, rotated 90°, two-page spread, page 3 with
// an in-page offset, thumbnails + Properties panels open) and then performs each
// action, asserting the view comes back unchanged. A second pass checks a zoom
// MODE (fit-width) is kept as a mode (re-fits on resize), horizontal scrolling,
// and that the preferred zoom is remembered across sessions.
//
// Usage: node tools/render-parity/verify-view-state.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

// A 6-page fixture, built in memory: every page carries a heading run (text
// edit target) and body lines (so scroll offsets land on real content).
const makeFixture = async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 6; i++) {
    const p = doc.addPage([612, 792]);
    p.drawText(`Heading of page ${i}`, { x: 72, y: 720, size: 24, font });
    for (let l = 0; l < 30; l++) p.drawText(`page ${i} body line ${l + 1} the quick brown fox`, { x: 72, y: 680 - l * 20, size: 11, font });
  }
  return Buffer.from(await doc.save());
};
const fixture = await makeFixture();

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/view-state.pdf') { res.setHeader('Content-Type', 'application/pdf'); return res.end(fixture); }
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
// Ephemeral port: other drivers may be running concurrently.
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const results = [];

// Everything the user would call "my view", read from the DOM.
const readView = () => page.evaluate(() => {
  const vp = document.querySelector('.cpdf__viewport');
  const pressed = (label) => document.querySelector(`[aria-label="${label}"]`)?.getAttribute('aria-pressed') === 'true';
  const vr = vp.getBoundingClientRect();
  const pages = [...document.querySelectorAll('.cpdf__page[data-page-index]')]
    .map((el) => ({ i: Number(el.dataset.pageIndex), r: el.getBoundingClientRect() }))
    .sort((a, b) => a.i - b.i);
  // The page under the viewport's top-left reading point + how far into it.
  const horizontal = !!document.querySelector('[aria-label="Vertical scrolling"]');
  // (Pages are sorted; the LAST one starting at/above the reading point is it —
  // robust to rotated layouts where page boxes overlap their row.)
  const probe = [...pages].reverse().find((p) => (horizontal ? p.r.left <= vr.left + 4 : p.r.top <= vr.top + 4)) ?? pages[0];
  const frac = probe ? (horizontal ? (vr.left - probe.r.left) / probe.r.width : (vr.top - probe.r.top) / probe.r.height) : 0;
  // Spread = two pages side by side on one row.
  const sideBySide = pages.length > 1 && Math.abs(pages[0].r.top - pages[1].r.top) < 2 && Math.abs(pages[0].r.left - pages[1].r.left) > 10;
  return {
    zoom: document.querySelector('.cpdf__zoomlabel')?.textContent?.trim(),
    scrollTop: Math.round(vp.scrollTop),
    fitWidth: pressed('Fit width'),
    page: document.querySelector('.cpdf__pageinput')?.value,
    topPage: probe ? probe.i + 1 : null,
    offset: Math.round(frac * 100) / 100,
    rotated: vp.dataset.viewRotation !== undefined && vp.dataset.viewRotation !== '0',
    spread: pressed('Two-page spread'),
    sideBySide,
    horizontal,
    thumbs: pressed('Page thumbnails'),
    props: pressed('Properties'),
  };
});
const KEYS = ['zoom', 'fitWidth', 'topPage', 'offset', 'rotated', 'spread', 'horizontal', 'thumbs', 'props'];
const diff = (a, b, keys = KEYS) => keys.filter((k) => (k === 'offset' ? Math.abs((a[k] ?? 0) - (b[k] ?? 0)) > 0.04 : a[k] !== b[k]));
const settle = async (ms = 1200) => {
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(ms);
};
// `prepare` runs first (it may legitimately move the view, e.g. clicking a text
// run scrolls it into view); the view is read right before `fn`, the action.
const step = async (name, fn, { keys = KEYS, prepare } = {}) => {
  let before = null;
  let lost = ['(action failed)'];
  let after = null;
  try {
    if (prepare) { await prepare(); await page.waitForTimeout(600); }
    before = await readView();
    await fn();
    await settle();
    after = await readView();
    lost = diff(before, after, keys);
  } catch (e) {
    console.log(`  ${name}: driver error ${e.message.split('\n')[0]}`);
    if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
  }
  results.push({ name, lost });
  if (lost.length && process.env.SHOTS) console.log('   before', JSON.stringify(before), '\n   after ', JSON.stringify(after));
  assert(lost.length === 0, `${name} keeps the view${lost.length ? ` — lost: ${lost.map((k) => `${k} ${JSON.stringify(before?.[k])}→${JSON.stringify(after?.[k])}`).join(', ')}` : ''}`);
  return after;
};

const scrollToPage3 = async () => {
  await page.locator('.cpdf__pageinput').fill('3');
  await page.locator('.cpdf__pageinput').press('Enter');
  await page.waitForTimeout(900);
  // ...and a bit into it (an in-page offset, not just the page top).
  await page.locator('.cpdf__viewport').evaluate((vp) => { vp.scrollTop += 180; });
  await page.waitForTimeout(600);
};
const zoomTo = async (pct) => {
  await page.locator('.cpdf__zoomlabel').click();
  await page.getByRole('menuitemradio', { name: `${pct}%` }).click();
  await page.waitForTimeout(600);
};

try {
  await page.goto(`http://127.0.0.1:${port}/?src=%2Fview-state.pdf`, { waitUntil: 'networkidle', timeout: 60000 });
  await settle(1500);
  await page.evaluate(() => { try { localStorage.removeItem('cpdf:view-prefs'); } catch { /* */ } });

  // ── Pass 1: numeric zoom + rotation + spread + panels + in-page position ──
  await zoomTo(150);
  await page.getByRole('button', { name: 'Rotate', exact: true }).click();
  await page.getByRole('button', { name: 'Two-page spread' }).click();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Page thumbnails' }).click();
  await page.getByRole('button', { name: 'Properties' }).click();
  await page.waitForTimeout(600);
  await scrollToPage3();
  const base = await readView();
  console.log('baseline view:', JSON.stringify(base));
  assert(base.zoom === '150%' && base.rotated && base.spread && base.thumbs && base.props && base.topPage >= 3, 'baseline: 150%, rotated, spread, panels open, at page 3+');

  const viewOnly = ['zoom', 'fitWidth', 'topPage', 'offset', 'rotated', 'spread', 'horizontal'];
  await step('window resize', async () => { await page.setViewportSize({ width: 1100, height: 860 }); await page.waitForTimeout(500); await page.setViewportSize({ width: 1280, height: 900 }); });
  await step('mode switch View→Edit→View', async () => {
    await page.getByRole('radio', { name: 'Edit mode' }).click(); await page.waitForTimeout(400);
    await page.getByRole('radio', { name: 'View mode' }).click();
  });
  await step('right panel Properties→Comments→Properties', async () => {
    await page.getByRole('tab', { name: 'Comments' }).click(); await page.waitForTimeout(300);
    await page.getByRole('tab', { name: 'Properties' }).click();
  });
  await step('close + reopen left panel', async () => {
    await page.getByRole('button', { name: 'Page thumbnails' }).click(); await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Page thumbnails' }).click();
  }, { keys: viewOnly });

  // Text edit: commit one edit then leave the tool (in-place openDocumentBuffer).
  await step('text edit commit + leave tool (in-place reload)', async () => {
    await page.getByRole('button', { name: /^Quick text edits/ }).click();
    await page.waitForTimeout(2500);
    await page.getByRole('radio', { name: 'View mode' }).click();
  }, { prepare: async () => {
    await page.getByRole('radio', { name: 'Edit mode' }).click(); await page.waitForTimeout(300);
    await page.getByRole('button', { name: /^Quick text edits/ }).click();
    const run = page.getByRole('button', { name: /Edit text: page 3 body line 1[0-9]? / }).first();
    await run.waitFor({ state: 'visible', timeout: 30000 });
    await run.click();
    const input = page.locator('.cpdf__textedit-input');
    await input.waitFor({ state: 'visible', timeout: 5000 });
    await input.fill('edited line');
    await input.press('Enter');
    await page.waitForTimeout(3000);
  } });

  // useScroll only refreshed on page-change events, so after an in-place
  // reload the status bar read "/ 0" (and Organize opened with no pages).
  assert(/\/\s*6/.test(await page.locator('.cpdf__pagetotal').textContent()), 'page count is known right after an in-place reload (not "/ 0")');

  // Organize → Apply (in-place openDocumentBuffer, page order unchanged).
  await step('organize pages → apply (in-place reload)', async () => {
    await page.getByRole('radio', { name: 'Edit mode' }).click(); await page.waitForTimeout(300);
    await page.getByRole('button', { name: /^Organize pages/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Organize pages' });
    await dialog.waitFor({ timeout: 10000 });
    const opts = dialog.getByRole('option');
    await opts.nth(5).click();
    await page.keyboard.press('r'); // rotate the LAST page (not in view) so Apply has work
    await dialog.getByRole('button', { name: 'Apply changes' }).click();
    await dialog.waitFor({ state: 'detached', timeout: 15000 });
    await page.waitForTimeout(1500);
    await page.getByRole('radio', { name: 'View mode' }).click();
  });

  // Host remount: Insert PDF (onDocumentReplaced → new src → key remount).
  // Deliberately MOVES to the inserted pages (UX audit: "Insert PDF doesn't go
  // to the new pages") — everything else about the view is kept.
  await step('insert PDF (host remount)', async () => {
    const chooser = page.waitForEvent('filechooser', { timeout: 8000 });
    chooser.catch(() => {});
    await page.getByRole('button', { name: 'Pages', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Insert PDF…' }).click();
    await (await chooser).setFiles(resolve(here, 'fixtures/sample.pdf'));
    await page.waitForTimeout(2500);
  }, { keys: KEYS.filter((k) => k !== 'topPage' && k !== 'offset') });
  const insertedInView = await page.evaluate(() => {
    const vr = document.querySelector('.cpdf__viewport').getBoundingClientRect();
    const r = document.querySelector('.cpdf__page[data-page-index="6"]')?.getBoundingClientRect();
    return !!r && r.bottom > vr.top + 20 && r.top < vr.bottom - 20;
  });
  assert(insertedInView, 'insert PDF lands on the inserted page (page 7 in view)');

  // Host remount: version undo (Ctrl+Z with no annotation history).
  await step('version undo ⌘Z (host remount)', async () => {
    await page.locator('.cpdf__viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(2500);
  }, { prepare: scrollToPage3 });

  // Redaction apply: by design redaction works in native orientation (rotation
  // snaps to 0 while marking), so rotation is excluded — everything else stays.
  // Find legitimately scrolls to the first match (and marking snaps rotation
  // to 0), so those run in `prepare`; the step measures the Apply reload itself.
  await step('redaction apply (in-place reload)', async () => {
    await page.getByRole('button', { name: 'Apply redactions' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Remove text & redact' }).click();
    await page.waitForTimeout(4000);
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: 'View mode' }).click();
  }, {
    keys: ['zoom', 'fitWidth', 'topPage', 'spread', 'horizontal', 'thumbs', 'props'],
    prepare: async () => {
      await page.getByRole('radio', { name: 'Edit mode' }).click(); await page.waitForTimeout(300);
      await page.getByRole('button', { name: 'Find in document' }).first().click();
      const input = page.locator('.cpdf__search input');
      await input.waitFor({ state: 'visible', timeout: 8000 });
      await input.fill('body line 30');
      await page.waitForTimeout(1300);
      await page.getByRole('button', { name: /Redact all/ }).click();
      await page.waitForTimeout(500);
    },
  });

  await step('full screen enter + exit', async () => {
    await page.getByRole('button', { name: 'Full screen' }).click(); await page.waitForTimeout(800);
    // Presentation hides the view bar; leave via the platform API (= Esc).
    await page.evaluate(() => document.fullscreenElement && document.exitFullscreen());
  }, { keys: ['zoom', 'fitWidth', 'topPage', 'spread', 'horizontal'] });

  // ── Pass 2: a zoom MODE stays a mode; horizontal scrolling survives ──
  await page.getByRole('button', { name: 'Fit width' }).click();
  await page.getByRole('button', { name: 'Horizontal scrolling' }).click();
  await page.waitForTimeout(800);
  const fw = await readView();
  assert(fw.fitWidth && fw.horizontal, 'pass 2 baseline: fit-width mode + horizontal scrolling');
  await step('insert PDF with fit-width + horizontal (host remount)', async () => {
    const chooser = page.waitForEvent('filechooser', { timeout: 8000 });
    chooser.catch(() => {});
    await page.getByRole('button', { name: 'Pages', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Insert PDF…' }).click();
    await (await chooser).setFiles(resolve(here, 'fixtures/sample.pdf'));
    await page.waitForTimeout(2500);
  }, { keys: ['fitWidth', 'horizontal', 'spread', 'rotated'] });
  const z1 = (await readView()).zoom;
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.waitForTimeout(1200);
  const z2 = (await readView()).zoom;
  assert(z1 !== z2 && (await readView()).fitWidth, `fit-width is kept as a MODE (re-fits on resize: ${z1} → ${z2})`);
  await page.setViewportSize({ width: 1280, height: 900 });

  // ── Pass 3: the preferred zoom is remembered across sessions ──
  await zoomTo(125);
  await page.waitForTimeout(400);
  const page2 = await context.newPage();
  page2.setDefaultTimeout(10000);
  await page2.goto(`http://127.0.0.1:${port}/?src=%2Fview-state.pdf`, { waitUntil: 'networkidle', timeout: 60000 });
  await page2.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
  await page2.waitForTimeout(1500);
  const fresh = await page2.locator('.cpdf__zoomlabel').textContent();
  assert(fresh?.trim() === '125%', `a newly opened document uses the remembered zoom (got ${fresh})`);
  const freshPage = await page2.locator('.cpdf__pageinput').inputValue();
  assert(freshPage === '1', 'a newly opened document still starts at page 1 (position is per-document)');
  await page2.close();

  console.log('\nSUMMARY (what each action lost):');
  for (const r of results) console.log(`  ${r.lost.length ? 'LOST ' + r.lost.join(', ') : 'kept'}\t${r.name}`);
  assert(errors.length === 0, `no page errors (${errors.length}) ${errors.slice(0, 2).join(' | ')}`);
} catch (e) {
  console.log('DRIVER ERROR:', e.message);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
