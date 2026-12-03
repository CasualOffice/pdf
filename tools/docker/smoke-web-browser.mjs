// Browser half of tools/docker/smoke-web.sh: against a running web image,
// load the site and the editor with sample.pdf and check that page 1 renders
// (PDFium-WASM via the served assets), the runtime config is applied and the
// served CSP/headers raise no violations.
//
//   node tools/docker/smoke-web-browser.mjs http://127.0.0.1:18080
import { createRequire } from 'node:module';

const require = createRequire(new URL('../render-parity/package.json', import.meta.url));
const { chromium } = require('playwright-core');

const base = (process.argv[2] ?? 'http://127.0.0.1:18080').replace(/\/$/, '');
const browser = await chromium.launch({ headless: true });
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) failed = true; };

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e}`));
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(`csp: ${m.text()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().startsWith(base)) problems.push(`${r.status()} ${r.url()}`);
  });

  // Site
  await page.goto(`${base}/`, { waitUntil: 'load' });
  assert((await page.title()).includes('Casual PDF'), `site / title: ${await page.title()}`);

  // Editor + sample.pdf
  await page.goto(`${base}/app/?src=${encodeURIComponent(`${base}/app/sample.pdf`)}`, { waitUntil: 'load' });
  const rendered = await page
    .waitForFunction(() => {
      const p = document.querySelector('.cpdf__page[data-page-index="0"]');
      const img = p?.querySelector('img');
      return !!img && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 30000 })
    .then(() => true, () => false);
  assert(rendered, 'editor renders page 1 of sample.pdf');
  const cfg = await page.evaluate(() => window.__CASUAL_PDF_CONFIG__ ?? null);
  assert(cfg?.convertUrl === 'http://localhost:8090', `runtime config loaded (${JSON.stringify(cfg)})`);
  const wantIsolated = /^(1|true|yes|on)$/i.test(process.env.SMOKE_ISOLATION ?? '');
  const isolated = await page.evaluate(() => self.crossOriginIsolated);
  assert(isolated === wantIsolated, `crossOriginIsolated = ${isolated} (want ${wantIsolated})`);
  assert(problems.length === 0, `no errors / CSP violations${problems.length ? ':\n  ' + problems.join('\n  ') : ''}`);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
