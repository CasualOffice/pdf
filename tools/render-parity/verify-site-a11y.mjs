// Marketing site quality gate: axe-core (WCAG 2.2 AA rules) must report 0
// violations on the home page, /tools/ and three tool pages at 1440 and 390 px, light
// and dark; no horizontal scroll; no layout shift after load (CLS ≈ 0); images
// below the fold are lazy. SHOTS=<dir> also saves full-page screenshots.
//
// Usage: pnpm build:site && node tools/render-parity/verify-site-a11y.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/site/dist');
let axeSource;
try { axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'); } catch {
  console.error('FAIL: axe-core is not installed (cd tools/render-parity && npm install --no-save axe-core)');
  process.exit(1);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const shots = process.env.SHOTS;

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const ROUTES = ['/', '/tools/', '/split-pdf/', '/sign-pdf/', '/redact-pdf/', '/compress-pdf/', '/pdf-to-excel/', '/pdf-to-word/', '/batch-pdf/', '/404.html'];
const browser = await chromium.launch({ headless: true });
try {
  for (const route of ROUTES) {
    for (const width of [1440, 390]) {
      for (const scheme of ['light', 'dark']) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
        const page = await ctx.newPage();
        await page.addInitScript(() => {
          window.__cls = 0;
          new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
        });
        await page.goto(base + route, { waitUntil: 'networkidle' });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        const tag = `${route} @${width} ${scheme}`;
        // Check (and screenshot) every section: below-the-fold sections use
        // content-visibility:auto, which would leave them unrendered for axe.
        await page.addStyleTag({ content: 'main > section { content-visibility: visible !important; }' });
        await page.waitForTimeout(100);
        await page.addScriptTag({ content: axeSource });
        const res = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } })).violations.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`));
        assert(res.length === 0, `${tag}: axe 0 violations${res.length ? `\n  ${res.join('\n  ')}` : ''}`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert(overflow <= 0, `${tag}: no horizontal scroll (${overflow}px)`);
        const cls = await page.evaluate(() => window.__cls);
        assert(cls < 0.02, `${tag}: no layout shift (CLS ${cls.toFixed(4)})`);
        if (width === 1440 && scheme === 'light') {
          const eagerBelow = await page.evaluate(() => [...document.images].filter((i) => i.loading !== 'lazy' && i.getBoundingClientRect().top > innerHeight).map((i) => i.src));
          assert(eagerBelow.length === 0, `${tag}: images below the fold are lazy${eagerBelow.length ? ` (${eagerBelow.join(', ')})` : ''}`);
        }
        if (shots) await page.evaluate(async () => { for (const i of document.images) i.loading = 'eager'; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
        if (shots) await page.screenshot({ path: join(shots, `${route.replace(/\//g, '_') || 'home'}-${width}-${scheme}.png`), fullPage: true });
        await ctx.close();
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nSITE A11Y: FAIL' : '\nSITE A11Y: PASS');
process.exit(failed ? 1 : 0);
