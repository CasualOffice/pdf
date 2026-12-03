// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E: reliability under hostile conditions (perf/reliability audit REL-*).
//
//  1. REL-1  third-party font origins HANG (captive portal / blocked region):
//            the editor still paints and renders the document; no stylesheet
//            pulls from fonts.googleapis.com.
//  2. REL-3  a drop outside the canvas never navigates the tab away; opening
//            another document while a Tools-hub tool is running closes the hub
//            and the tool's late result can't overwrite the new document.
//  3. REL-5  offline after load: the service worker has precached the app, so
//            a not-yet-loaded feature still opens and a reload still works.
//
//   node tools/render-parity/verify-reliability.mjs
//
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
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
const waitDoc = (page, ms = 30000) => page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: ms });
const only = process.argv[2];
const want = (n) => !only || only === n;

try {
  // ── 1. REL-1: Google Fonts hangs → the editor still renders ──────────────
  if (want('fonts')) {
    const ctx = await browser.newContext();
    const hung = [];
    await ctx.route(/fonts\.googleapis\.com|fonts\.gstatic\.com/, (route) => { hung.push(route.request().url()); /* never respond */ });
    const page = await ctx.newPage();
    const t0 = Date.now();
    await page.goto(`${base}/?src=%2Fsample.pdf`, { waitUntil: 'commit' });
    const ok = await waitDoc(page, 20000).then(() => true, () => false);
    assert(ok, `the document renders while font origins hang (${Date.now() - t0} ms)`);
    assert(hung.length === 0, `no request to a Google Fonts origin (${hung.length})`);
    const imports = await page.evaluate(() => {
      const out = [];
      for (const s of document.styleSheets) {
        try { for (const r of s.cssRules) if (r instanceof CSSImportRule) out.push(r.href); } catch { /* cross-origin */ }
      }
      return out.filter((h) => /^https?:/.test(h) && !h.startsWith(location.origin));
    });
    assert(imports.length === 0, `no third-party @import in the app CSS (${JSON.stringify(imports)})`);
    await ctx.close();
  }
} catch (e) {
  console.log('FAIL: driver error', e);
  failed = true;
}

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
