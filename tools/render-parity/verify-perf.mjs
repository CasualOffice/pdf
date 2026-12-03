// Perf budget E2E — the editor must stay fast and must not leak on large,
// real-world documents. Generates three fixtures (make-perf-fixtures.mjs):
//   • text-500.pdf    500 pages of text   → first page, jump-to-last, fling, zoom,
//                                            thumbnails, search, organize grid, download
//   • scan-50.pdf     50 image pages (~60 MB) → first page, jump-to-last, fling, download
//   • annots-2000.pdf 2,000 annotations   → first page, comments panel, fling
// …and runs leak loops (20 text-edit commits, 20 undo/redo, 20 panel open/close)
// checking the JS heap (after forced GC), live blob: URLs, and DOM listeners.
//
// Every step has an explicit timeout. Budgets are GENEROUS (≈2-3× a measured
// laptop run) so CI noise can't flake them — they exist to catch regressions
// of the "500 pages now takes 20 s" / "every edit leaks a 60 MB blob" kind.
//
// Usage: node tools/render-parity/verify-perf.mjs [--fixtures DIR] [--report] [--throttle N]
//   (build first: pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/sample.pdf)
//   --report  print every metric, never fail (for before/after tables)
//   --only text|scan|annots   run one fixture's block
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { makeTextDoc, makeScanDoc, makeAnnotDoc } from './make-perf-fixtures.mjs';
import { tool, appMenu } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv.includes('--dist') ? process.argv[process.argv.indexOf('--dist') + 1] : resolve(here, '../../apps/web/dist'));
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const REPORT = process.argv.includes('--report');
const ONLY = arg('--only');
const fixDir = resolve(arg('--fixtures') || join(tmpdir(), 'cpdf-perf-fixtures'));
// --throttle N: CPU-throttle the page N× (main thread) to approximate a slower
// laptop locally — for before/after tables; budgets assume no throttling.
const THROTTLE = Number(arg('--throttle') || 1);

// ── Budgets (ms unless noted) ────────────────────────────────────────────────
const BUDGET = {
  'text.firstPage': 6000,
  'text.jumpLast': 4000,
  'text.flingLongTaskMax': 600, // longest single main-thread task while flinging
  'text.flingFps': 20, // minimum
  'text.zoom': 3000,
  'text.thumbs': 3000,
  'text.searchFirst': 1500, // first (partial) results of a 500-page search, incl. the 200 ms typing debounce
  'text.search': 8000, // complete: ~6k hits over 500 pages, streamed per page from the engine worker
  'text.searchLongTaskMax': 300, // no main-thread freeze while hits stream in (was a single 1.5–6 s task)
  'text.searchRare': 1500, // rare term after the background text index is built (pruned to matching pages)
  'text.organize': 4000,
  'text.organizeImgs': 120, // max <img> rendered by the grid (virtualized)
  'text.download': 6000,
  'text.textEdit': 4000,
  'scan.firstPage': 10000,
  'scan.jumpLast': 6000,
  'scan.download': 15000,
  'annots.firstPage': 8000,
  'annots.comments': 4000,
  'annots.commentRows': 250, // annotation index is paged, not 2,000 rows at once
  'annots.scrollFps': 25, // minimum — reading-speed scroll over 40 annotations/page (was ~36 here, ~10 at 4× CPU throttle)
  'annots.scrollLongTaskMax': 300,
  'leak.heapGrowthMB': 40, // after 20 commits + 20 undo/redo + 20 panel toggles, after GC
  'leak.blobs': 8, // live blob: URLs at the end of the leak loops
  'leak.listenerGrowth': 400,
  'leak.openDocs': 2, // engine documents open after 20 commits + exit reload (replaced ones are closed)
};

// ── Static server (dist + fixtures under /perf/) ─────────────────────────────
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.ttf': 'font/ttf' };
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const base = p.startsWith('/perf/') ? fixDir : root;
    const rel = p.startsWith('/perf/') ? p.slice('/perf'.length) : p;
    const fp = join(base, normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    const s = await stat(fp);
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.setHeader('Content-Length', s.size);
    createReadStream(fp).pipe(res);
  } catch { res.statusCode = 404; res.end('nf'); }
});
const PORT = Number(process.env.PERF_PORT || 8193);
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${PORT}`;

// ── Fixtures ─────────────────────────────────────────────────────────────────
const { mkdir } = await import('node:fs/promises');
await mkdir(fixDir, { recursive: true });
const tg = Date.now();
if (!existsSync(join(fixDir, 'text-500.pdf'))) await makeTextDoc(join(fixDir, 'text-500.pdf'), 500);
if (!existsSync(join(fixDir, 'annots-2000.pdf'))) await makeAnnotDoc(join(fixDir, 'annots-2000.pdf'), 2000);
if (!existsSync(join(fixDir, 'scan-50.pdf'))) await makeScanDoc(join(fixDir, 'scan-50.pdf'), 50);
console.log(`fixtures ready in ${fixDir} (${Date.now() - tg} ms)`);

const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true, args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });

const results = {};
let failed = false;
const record = (key, value, unit = 'ms') => {
  results[key] = value;
  const b = BUDGET[key];
  let ok = true;
  if (b !== undefined && typeof value === 'number') ok = key.endsWith('Fps') ? value >= b : value <= b;
  if (value === 'TIMEOUT' || value === 'ERROR') ok = false;
  const budget = b === undefined ? '' : key.endsWith('Fps') ? ` (budget ≥ ${b})` : ` (budget ≤ ${b}${unit === 'ms' ? ' ms' : ''})`;
  const v = typeof value === 'number' ? Math.round(value * 10) / 10 : value;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${key} = ${v}${typeof value === 'number' && unit ? ' ' + unit : ''}${budget}`);
  if (!ok && !REPORT) failed = true;
};
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms} ms: ${what}`)), ms))]);
/** Time `fn` (wall clock, ms) with a hard timeout; records TIMEOUT/ERROR instead of throwing. */
async function step(key, ms, fn, unit = 'ms') {
  const t0 = performance.now();
  try {
    const v = await withTimeout(fn(), ms, key);
    record(key, typeof v === 'number' ? v : performance.now() - t0, unit);
    return true;
  } catch (e) {
    console.log(`  ${key}: ${e.message.split('\n')[0]}`);
    record(key, /timeout/.test(e.message) ? 'TIMEOUT' : 'ERROR');
    return false;
  }
}

// Instrumentation injected before any app code: live blob-URL tracking, long
// tasks, and a frame recorder for fling FPS.
const INIT = () => {
  const live = new Set();
  const c = URL.createObjectURL.bind(URL);
  const r = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (o) => { const u = c(o); live.add(u); return u; };
  URL.revokeObjectURL = (u) => { live.delete(u); return r(u); };
  window.__perf = { live, longtasks: [], frames: null };
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.longtasks.push({ start: e.startTime, dur: e.duration }); })
      .observe({ type: 'longtask', buffered: true });
  } catch { /* unsupported */ }
  window.__perf.startFrames = () => {
    const f = (window.__perf.frames = []);
    let last = performance.now();
    const tick = (t) => { if (window.__perf.frames !== f) return; f.push(t - last); last = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  window.__perf.stopFrames = () => { const f = window.__perf.frames || []; window.__perf.frames = null; return f; };
};

async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await context.addInitScript(INIT);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  if (THROTTLE > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  return { context, page, errors, cdp };
}
async function heapMB(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  await new Promise((r) => setTimeout(r, 200));
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  return usedSize / 1048576;
}
async function domCounters(cdp) {
  try { return await cdp.send('Memory.getDOMCounters'); } catch { return { jsEventListeners: 0, nodes: 0 }; }
}
async function goFirst(page) {
  // Settle any fling momentum first, then jump (twice — a late wheel event can
  // land after the first jump).
  await page.waitForTimeout(500);
  for (let i = 0; i < 2; i++) {
    await tool(page, 'First page').catch(() => {});
    await page.waitForTimeout(300);
  }
  // Right after a hard fling the page counter can lag behind the scroll (the
  // button may still read "on page 1"); fall back to scrolling the viewport.
  try {
    await waitImgLoaded(page, 1, 5000);
  } catch {
    await page.evaluate(() => { const v = document.querySelector('.cpdf__viewport'); if (v) v.scrollTop = 0; });
    await waitImgLoaded(page, 1, 30000);
  }
}
const pageImg = (page, n) => page.locator(`.cpdf__viewport img[aria-label="Page ${n}"]`);
async function waitImgLoaded(page, n, timeout) {
  await page.waitForFunction((n) => {
    const img = document.querySelector(`.cpdf__viewport img[aria-label="Page ${n}"]`);
    return !!img && img.complete && img.naturalWidth > 0;
  }, n, { timeout, polling: 16 });
}
async function openDoc(page, file, key, budgetMs) {
  const t0 = Date.now();
  await page.goto(`${ORIGIN}/?src=${encodeURIComponent('/perf/' + file)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await step(key, budgetMs * 3, async () => { await waitImgLoaded(page, 1, budgetMs * 3); return Date.now() - t0; });
}
async function fling(page, keyPrefix, ms = 2500) {
  await page.locator('.cpdf__viewport').hover();
  const top0 = await page.locator('.cpdf__viewport').evaluate((v) => v.scrollTop);
  await page.evaluate(() => { window.__perf.longtasks.length = 0; window.__perf.startFrames(); });
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { await page.mouse.wheel(0, 1800); await page.waitForTimeout(16); }
  const { frames, lts } = await page.evaluate(() => ({ frames: window.__perf.stopFrames(), lts: window.__perf.longtasks.slice() }));
  const top1 = await page.locator('.cpdf__viewport').evaluate((v) => v.scrollTop);
  console.log(`INFO: ${keyPrefix} fling scrolled ${Math.round(top1 - top0)} px`);
  const total = frames.reduce((a, b) => a + b, 0);
  const fps = frames.length / (total / 1000 || 1);
  record(`${keyPrefix}.flingFps`, fps, 'fps');
  record(`${keyPrefix}.flingLongTaskMax`, lts.reduce((m, l) => Math.max(m, l.dur), 0));
  record(`${keyPrefix}.flingLongTasks`, lts.length, '');
}
async function jumpLast(page, key, last, budgetMs) {
  await step(key, budgetMs * 3, async () => {
    const t0 = Date.now();
    await tool(page, 'Last page');
    await waitImgLoaded(page, last, budgetMs * 3);
    return Date.now() - t0;
  });
}
async function download(page, key, budgetMs) {
  await step(key, budgetMs * 3, async () => {
    const t0 = Date.now();
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: budgetMs * 3 }),
      page.getByRole('button', { name: /^Download/ }).first().click({ timeout: 5000 }),
    ]);
    const ms = Date.now() - t0;
    await dl.cancel().catch(() => {});
    return ms;
  });
}

// ── 500-page text document ───────────────────────────────────────────────────
async function textBlock() {
  console.log('\n— text-500.pdf (500 pages) —');
  const { context, page, errors, cdp } = await newPage();
  try {
    await openDoc(page, 'text-500.pdf', 'text.firstPage', BUDGET['text.firstPage']);
    await jumpLast(page, 'text.jumpLast', 500, BUDGET['text.jumpLast']);
    await goFirst(page);
    await fling(page, 'text');
    await goFirst(page);

    await step('text.zoom', BUDGET['text.zoom'] * 3, async () => {
      const before = await pageImg(page, 1).evaluate((i) => i.naturalWidth);
      const t0 = Date.now();
      await page.getByRole('button', { name: 'Zoom in' }).click({ timeout: 5000 });
      await page.waitForFunction((w) => {
        const img = document.querySelector('.cpdf__viewport img[aria-label="Page 1"]');
        return !!img && img.complete && img.naturalWidth > w;
      }, before, { timeout: BUDGET['text.zoom'] * 3, polling: 16 });
      return Date.now() - t0;
    });
    await page.getByRole('button', { name: 'Fit width' }).click({ timeout: 5000 }).catch(() => {});

    await step('text.thumbs', BUDGET['text.thumbs'] * 3, async () => {
      const t0 = Date.now();
      await page.getByRole('button', { name: 'Page thumbnails' }).click({ timeout: 5000 });
      await page.waitForFunction(() => {
        const img = document.querySelector('.cpdf__thumb img');
        return !!img && img.complete && img.naturalWidth > 0;
      }, null, { timeout: BUDGET['text.thumbs'] * 3, polling: 16 });
      return Date.now() - t0;
    });
    results['text.thumbButtons'] = await page.locator('.cpdf__thumb').count();
    console.log(`INFO: thumbnail buttons in DOM = ${results['text.thumbButtons']}`);
    await page.getByRole('button', { name: 'Page thumbnails' }).click({ timeout: 5000 });

    // Full-text search: first (partial) results, then the complete count. The
    // find bar streams results per page (data-searching while running).
    const hitsNow = () => page.evaluate(() => Number((document.querySelector('.cpdf__search-count')?.textContent || '0/0').split('/')[1] || 0));
    const searchDone = (timeout, maxHits = Infinity) => page.waitForFunction((maxHits) => {
      const bar = document.querySelector('.cpdf__search');
      const n = Number((document.querySelector('.cpdf__search-count')?.textContent || '0/0').split('/')[1] || 0);
      return !!bar && !bar.hasAttribute('data-searching') && n > 0 && n <= maxHits;
    }, maxHits, { timeout, polling: 16 });
    let tSearch0 = 0;
    await step('text.searchFirst', BUDGET['text.searchFirst'] * 3, async () => {
      await page.getByRole('button', { name: /^Find in document/ }).click({ timeout: 5000 });
      const input = page.locator('input[aria-label="Find in document"]');
      await input.waitFor({ state: 'visible', timeout: 5000 });
      tSearch0 = Date.now();
      await input.fill('parity');
      await page.waitForFunction(() => Number((document.querySelector('.cpdf__search-count')?.textContent || '0/0').split('/')[1] || 0) > 0, null, { timeout: BUDGET['text.searchFirst'] * 3, polling: 16 });
      return Date.now() - tSearch0;
    });
    console.log(`INFO: hits at first paint = ${await hitsNow().catch(() => '?')}`);
    await step('text.search', BUDGET['text.search'] * 3, async () => {
      await searchDone(BUDGET['text.search'] * 3);
      return Date.now() - tSearch0;
    });
    results['text.searchHits'] = (await page.locator('.cpdf__search-count').textContent()) || '';
    // Main-thread freeze while the hits streamed in (was one multi-second task).
    record('text.searchLongTaskMax', await page.evaluate((t0) => window.__perf.longtasks.filter((l) => l.start >= performance.now() - (Date.now() - t0)).reduce((m, l) => Math.max(m, l.dur), 0), tSearch0));
    // A rare term once the background text index is built: only pages that can
    // match are searched (the index builds at idle after the find bar opens).
    await page.waitForTimeout(4000);
    await step('text.searchRare', BUDGET['text.searchRare'] * 3, async () => {
      const input = page.locator('input[aria-label="Find in document"]');
      const t0 = Date.now();
      await input.fill('Section 250:');
      await input.press('Enter'); // search now (skip the typing debounce)
      await searchDone(BUDGET['text.searchRare'] * 3, 5); // the new result, not the previous query's
      return Date.now() - t0;
    });
    results['text.searchRareHits'] = (await page.locator('.cpdf__search-count').textContent()) || '';
    await page.keyboard.press('Escape');
    await goFirst(page); // the rare hit scrolled to page 250; the steps below start at page 1

    await download(page, 'text.download', BUDGET['text.download']);

    // Organize grid (Edit mode).
    await page.getByRole('radio', { name: 'Edit mode' }).click({ timeout: 5000 });
    await step('text.organize', BUDGET['text.organize'] * 3, async () => {
      const t0 = Date.now();
      await tool(page, 'Organize pages');
      await page.waitForFunction(() => {
        const img = document.querySelector('.cpdf__organize-grid img');
        return !!img && img.complete && img.naturalWidth > 0;
      }, null, { timeout: BUDGET['text.organize'] * 3, polling: 16 });
      return Date.now() - t0;
    });
    await page.waitForTimeout(1500);
    record('text.organizeImgs', await page.locator('.cpdf__organize-grid img').count(), '');
    await page.getByRole('dialog', { name: 'Organize pages' }).getByRole('button', { name: 'Cancel' }).click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);

    // Text edit + leak loops.
    await leakLoops(page, cdp, 'text');
    record('text.pageErrors', errors.length, '');
    errors.forEach((e) => console.log('  page error:', e.slice(0, 200)));
  } catch (e) {
    console.log('DRIVER ERROR (text):', e.message.split('\n').slice(0, 6).join('\n')); failed = true;
    if (process.env.PERF_SHOT) await page.screenshot({ path: process.env.PERF_SHOT }).catch(() => {});
  } finally { await context.close(); }
}

async function leakLoops(page, cdp, prefix) {
  const heap0 = await heapMB(cdp);
  const dom0 = await domCounters(cdp);
  const blobs0 = await page.evaluate(() => window.__perf.live.size);
  console.log(`INFO: heap before leak loops = ${heap0.toFixed(1)} MB, blobs = ${blobs0}, listeners = ${dom0.jsEventListeners}`);

  await tool(page, /^Quick text edits/);
  const N = 20;
  const commits = [];
  for (let i = 0; i < N; i++) {
    const run = page.getByRole('button', { name: /^Edit text: Section 1: / }).first();
    const ok = await step(i === 0 ? `${prefix}.textEdit` : `${prefix}.textEdit#${i}`, 20000, async () => {
      await run.waitFor({ state: 'visible', timeout: 15000 });
      await run.click({ timeout: 5000 });
      const inp = page.locator('.cpdf__textedit-input');
      await inp.waitFor({ state: 'visible', timeout: 5000 });
      await inp.fill(`Section 1: Edit ${i}`);
      const t0 = Date.now();
      await inp.press('Enter');
      // Committed = the page patch for page 1 shows the new bitmap and no commit is in flight.
      await page.waitForFunction(() => !document.querySelector('[data-testid=textedit-pending]') && !!document.querySelector('[data-testid=page-patch]'), null, { timeout: 15000, polling: 16 });
      return Date.now() - t0;
    }).catch(() => false);
    if (!ok) break;
    if (i > 0) commits.push(results[`${prefix}.textEdit#${i}`]), delete results[`${prefix}.textEdit#${i}`];
  }
  if (commits.length) record(`${prefix}.textEditMedian`, commits.sort((a, b) => a - b)[Math.floor(commits.length / 2)]);
  // 20 undo + 20 redo (per-commit text-edit history).
  await step(`${prefix}.undoRedo40`, 120000, async () => {
    for (let i = 0; i < N; i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(60); }
    for (let i = 0; i < N; i++) { await page.keyboard.press('Control+Shift+z'); await page.waitForTimeout(60); }
    await page.waitForTimeout(1500);
  });
  // Leave text editing (single document reload).
  await step(`${prefix}.textEditExit`, 30000, async () => {
    const t0 = Date.now();
    await tool(page, /^Quick text edits/);
    await page.waitForFunction(() => !document.querySelector('[data-testid=page-patch]'), null, { timeout: 25000, polling: 16 });
    await waitImgLoaded(page, 1, 25000);
    return Date.now() - t0;
  });
  // 20 panel open/close cycles (thumbnails, comments, find).
  await step(`${prefix}.panels60`, 120000, async () => {
    for (let i = 0; i < N; i++) {
      await page.getByRole('button', { name: 'Page thumbnails' }).click({ timeout: 5000 });
      await page.waitForTimeout(80);
      await page.getByRole('button', { name: 'Page thumbnails' }).click({ timeout: 5000 });
      await page.getByRole('button', { name: 'Comments & annotations' }).click({ timeout: 5000 });
      await page.waitForTimeout(80);
      await page.getByRole('button', { name: 'Comments & annotations' }).click({ timeout: 5000 });
      await page.getByRole('button', { name: /^Find in document/ }).click({ timeout: 5000 });
      await page.waitForTimeout(40);
      await page.keyboard.press('Escape');
    }
  });
  // Let the debounced autosave snapshot run, then measure.
  await page.waitForTimeout(3500);
  const heap1 = await heapMB(cdp);
  const dom1 = await domCounters(cdp);
  const blobs1 = await page.evaluate(() => window.__perf.live.size);
  console.log(`INFO: heap after = ${heap1.toFixed(1)} MB, blobs = ${blobs1}, listeners = ${dom1.jsEventListeners}, nodes = ${dom1.nodes}`);
  record('leak.heapGrowthMB', heap1 - heap0, 'MB');
  record('leak.blobs', blobs1, '');
  record('leak.listenerGrowth', dom1.jsEventListeners - dom0.jsEventListeners, '');
  record('leak.heapEndMB', heap1, 'MB');
  // Every in-place reload opens a new engine document; the replaced one must be
  // closed (else each edit keeps a full copy of the PDF in wasm memory).
  await page.waitForTimeout(2000);
  record('leak.openDocs', await page.evaluate(() => window.__casualPdfDebug?.openDocuments?.() ?? -1), '');
}

// ── 50-page image-heavy scan (~60 MB) ────────────────────────────────────────
async function scanBlock() {
  console.log('\n— scan-50.pdf (50 image pages, ~60 MB) —');
  const { context, page, errors, cdp } = await newPage();
  try {
    await openDoc(page, 'scan-50.pdf', 'scan.firstPage', BUDGET['scan.firstPage']);
    await jumpLast(page, 'scan.jumpLast', 50, BUDGET['scan.jumpLast']);
    await goFirst(page);
    await fling(page, 'scan');
    await download(page, 'scan.download', BUDGET['scan.download']);
    record('scan.heapMB', await heapMB(cdp), 'MB');
    record('scan.pageErrors', errors.length, '');
  } catch (e) {
    console.log('DRIVER ERROR (scan):', e.message.split('\n')[0]); failed = true;
  } finally { await context.close(); }
}

// ── 2,000 annotations ────────────────────────────────────────────────────────
async function annotsBlock() {
  console.log('\n— annots-2000.pdf (2,000 annotations) —');
  const { context, page, errors, cdp } = await newPage();
  try {
    await openDoc(page, 'annots-2000.pdf', 'annots.firstPage', BUDGET['annots.firstPage']);
    await step('annots.comments', BUDGET['annots.comments'] * 3, async () => {
      const t0 = Date.now();
      await page.getByRole('button', { name: 'Comments & annotations' }).click({ timeout: 5000 });
      await page.locator('.cpdf__comment-row').first().waitFor({ state: 'visible', timeout: BUDGET['annots.comments'] * 3 });
      return Date.now() - t0;
    });
    record('annots.commentRows', await page.locator('.cpdf__comment-row').count(), '');
    await page.getByRole('button', { name: 'Comments & annotations' }).click({ timeout: 5000 });
    await page.waitForTimeout(500);
    // Reading-speed scroll (300 px wheel steps for 3 s — stays inside the
    // document, unlike the fling) through pages carrying 40 annotations each.
    await page.locator('.cpdf__viewport').hover();
    await page.evaluate(() => { window.__perf.longtasks.length = 0; window.__perf.startFrames(); });
    const ts = Date.now();
    while (Date.now() - ts < 3000) { await page.mouse.wheel(0, 300); await page.waitForTimeout(16); }
    {
      const { frames, lts } = await page.evaluate(() => ({ frames: window.__perf.stopFrames(), lts: window.__perf.longtasks.slice() }));
      const total = frames.reduce((a, b) => a + b, 0);
      record('annots.scrollFps', frames.length / (total / 1000 || 1), 'fps');
      record('annots.scrollLongTaskMax', lts.reduce((m, l) => Math.max(m, l.dur), 0));
    }
    await goFirst(page);
    await fling(page, 'annots');
    record('annots.heapMB', await heapMB(cdp), 'MB');
    record('annots.pageErrors', errors.length, '');
  } catch (e) {
    console.log('DRIVER ERROR (annots):', e.message.split('\n')[0]); failed = true;
  } finally { await context.close(); }
}

try {
  if (!ONLY || ONLY === 'text') await textBlock();
  if (!ONLY || ONLY === 'scan') await scanBlock();
  if (!ONLY || ONLY === 'annots') await annotsBlock();
} catch (e) { console.log('DRIVER ERROR:', e.message); failed = true; }
finally { await browser.close(); server.close(); }
console.log('\nRESULTS', JSON.stringify(results));
console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
process.exit(failed ? 1 : 0);
