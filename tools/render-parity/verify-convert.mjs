// E2E: the Convert tools (All tools → Convert) against a MOCKED conversion
// service on a second origin (so CORS + bearer auth are exercised for real).
//  - no server configured → each tool explains how to enable conversion (never a raw failure);
//  - Settings: server URL + token → "Runs on: your conversion server at …";
//  - Convert to PDF/A → download + "Validate result" (report: Passes);
//  - Validate (PDF/UA) → readable report grouped by clause with plain titles;
//  - PDF → Word via the server; PDF → Excel on this device (openpyxl reads it);
//  - Word → PDF → "Open in editor" renders the result;
//  - Cancel mid-conversion (slow server) and a 401 → plain-language error.
//
// Build first: pnpm -C apps/web build && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/
// Usage: node tools/render-parity/verify-convert.mjs
import { createServer } from 'node:http';
import { readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { appMenuItem } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = 8181;
const svcPort = 8182;
const TOKEN = 'e2e-token';
const samplePdf = await readFile(join(here, 'fixtures/sample.pdf'));
const passReport = await readFile(join(here, 'fixtures/verapdf-2b-pass.json'));
const uaReport = await readFile(join(here, 'fixtures/verapdf-ua1-fail.json'));

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png', '.onnx': 'application/octet-stream' };
const app = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/sample.pdf') { res.setHeader('Content-Type', 'application/pdf'); res.end(samplePdf); return; }
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});

// ── Mock conversion service (same contract as services/convert) ─────────────
const seen = [];
let mode = 'ok'; // 'ok' | 'slow' | 'unauthorized'
const svc = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', `http://127.0.0.1:${port}`);
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
  const path = new URL(req.url, 'http://x').pathname;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString('latin1');
  const field = (name) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(body)?.[1];
  seen.push({ path, auth: req.headers.authorization, profile: field('profile'), level: field('level'), to: field('to') });
  const json = (status, obj) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
  if (req.headers.authorization !== `Bearer ${TOKEN}` || mode === 'unauthorized') {
    return json(401, { error: { code: 'unauthorized', message: 'The access token is missing or wrong. Check the token in the editor’s conversion settings.' } });
  }
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 4000));
  if (path === '/v1/capabilities') return json(200, { toPdf: ['docx', 'xlsx', 'pptx', 'md'], urlToPdf: true, fromPdf: ['docx', 'pptx'], pdfa: ['1b', '2b', '3b'], validate: ['auto', '1b', '2b', '3b', 'ua1'], maxBytes: 52428800, timeoutMs: 120000 });
  if (path === '/v1/pdfa' || path === '/v1/to-pdf') { res.setHeader('Content-Type', 'application/pdf'); return res.end(samplePdf); }
  if (path === '/v1/from-pdf') { res.setHeader('Content-Type', 'application/octet-stream'); return res.end(Buffer.from('PK\u0003\u0004 fake docx')); }
  if (path === '/v1/validate') { res.setHeader('Content-Type', 'application/json'); return res.end(field('profile') === 'ua1' ? uaReport : passReport); }
  json(404, { error: { code: 'not_found', message: 'Not found.' } });
});
await Promise.all([new Promise((r) => app.listen(port, '127.0.0.1', r)), new Promise((r) => svc.listen(svcPort, '127.0.0.1', r))]);

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const dir = await mkdtemp(join(tmpdir(), 'cpdf-convert-'));

async function openTool(name) {
  await appMenuItem(page, /All tools/);
  const hub = page.getByRole('dialog', { name: 'All tools' });
  await hub.waitFor({ timeout: 5000 });
  await hub.getByRole('button', { name }).click();
  return page.getByRole('dialog', { name });
}
async function closeHub() {
  await page.locator('.tools-hub__close').click();
  await page.locator('.tools-hub').waitFor({ state: 'detached', timeout: 5000 });
}

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/sample.pdf')}`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 30000 });

  // The Convert category lists the four tools.
  await appMenuItem(page, /All tools/);
  const hub = page.getByRole('dialog', { name: 'All tools' });
  const convert = hub.getByRole('region', { name: 'Convert' });
  for (const t of ['Word/Excel/PowerPoint to PDF', 'PDF to Word/Excel/PowerPoint', 'Convert to PDF/A', 'Validate PDF/A / accessibility']) {
    assert(await convert.getByRole('button', { name: t }).count() === 1, `Convert category has “${t}”`);
  }
  await closeHub();

  // 1. Nothing configured → explain how to enable, not fail.
  let panel = await openTool('Convert to PDF/A');
  await panel.getByTestId('convert-enable').waitFor();
  const enableText = await panel.getByTestId('convert-enable').textContent();
  assert(/desktop app/i.test(enableText) && /conversion server/i.test(enableText), 'no converter → explains desktop app + own server');
  // UXD-17: end users see no developer setup (tokens, .env, repo paths).
  assert(!/\.env|CONVERT_TOKEN|VITE_CONVERT_URL|services\/convert/.test(enableText), 'no developer setup text shown to end users');
  assert(!(await panel.getByLabel('Server address').isVisible()), 'server settings start collapsed');
  assert(await page.getByText('Your own converter').count() === 1, 'hub badge says “Your own converter”, not “Runs on this device”');

  // 2. Configure the server in Settings (the collapsed admin section).
  await panel.getByText('Admin: connect a server').click();
  await panel.getByRole('button', { name: 'Save and connect' }).click();
  assert(await panel.getByRole('alert').filter({ hasText: 'server address' }).count() === 1, 'saving with no address says what is missing');
  await panel.getByLabel('Server address').fill(`http://127.0.0.1:${svcPort}`);
  await panel.getByLabel('Access token').fill(TOKEN);
  await panel.getByRole('button', { name: 'Save and connect' }).click();
  const where = panel.getByTestId('convert-where');
  await where.waitFor();
  assert((await where.textContent()).includes(`your conversion server at 127.0.0.1:${svcPort}`), 'shows WHERE it runs (the configured server)');
  assert(await panel.getByRole('radio', { name: /PDF\/A-2b/ }).isChecked(), 'PDF/A-2b is the recommended default');

  // 3. Convert to PDF/A → download → validate.
  await panel.getByRole('button', { name: 'Convert to PDF/A' }).click();
  await panel.getByTestId('convert-result').waitFor();
  assert(seen.some((s) => s.path === '/v1/pdfa' && s.level === '2b' && s.auth === `Bearer ${TOKEN}`), 'PDF/A request carried the level and bearer token');
  const [dl] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: /^Download .*-pdfa-2b\.pdf$/ }).click()]);
  assert(/-pdfa-2b\.pdf$/.test(dl.suggestedFilename()), `download name ${dl.suggestedFilename()}`);
  await panel.getByRole('button', { name: 'Validate result' }).click();
  await panel.getByTestId('validation-verdict').waitFor();
  assert((await panel.getByTestId('validation-verdict').textContent()) === 'Passes', 'validation of the result: Passes');
  await closeHub();

  // 4. Validate PDF/UA → readable report grouped by clause.
  panel = await openTool('Validate PDF/A / accessibility');
  await panel.getByRole('radio', { name: /PDF\/UA-1/ }).check();
  await panel.getByRole('button', { name: 'Validate' }).click();
  await panel.getByTestId('validation-report').waitFor();
  assert((await panel.getByTestId('validation-verdict').textContent()) === 'Does not pass', 'PDF/UA verdict: Does not pass');
  const groups = panel.getByTestId('validation-group');
  assert(await groups.count() >= 3, `grouped by clause (${await groups.count()} groups)`);
  assert(await panel.getByText('Tagging and reading structure').count() > 0, 'plain-language clause title (7.1)');
  await panel.getByText('Tagging and reading structure').first().click();
  assert(await panel.getByText(/Screen readers need every piece of content/).isVisible(), 'expanding a clause shows the plain explanation');
  await closeHub();

  // 5. PDF → Word (server) and PDF → Excel (this device).
  panel = await openTool('PDF to Word/Excel/PowerPoint');
  await panel.getByTestId('convert-where').waitFor();
  assert(/positioned text box/.test(await panel.getByTestId('convert-quality').textContent()), 'honest quality note for Word');
  await panel.getByRole('button', { name: 'Convert to Word' }).click();
  await panel.getByTestId('convert-result').waitFor();
  const [docx] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: /^Download .*\.docx$/ }).click()]);
  assert(docx.suggestedFilename().endsWith('.docx') && seen.some((s) => s.path === '/v1/from-pdf' && s.to === 'docx'), 'PDF → Word via the server');
  await panel.getByRole('button', { name: 'Convert to another format' }).click();
  await panel.getByRole('radio', { name: /Excel/ }).check();
  assert(/this device/.test(await panel.getByTestId('convert-where').textContent()), 'PDF → Excel says it runs on this device');
  const before = seen.length;
  await panel.getByRole('button', { name: 'Convert to Excel' }).click();
  await panel.getByTestId('convert-result').waitFor({ timeout: 30000 });
  const [xl] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: /^Download .*\.xlsx$/ }).click()]);
  const xlPath = join(dir, 'out.xlsx');
  await xl.saveAs(xlPath);
  const cells = execFileSync('python3', ['-c', `
import openpyxl, sys
wb = openpyxl.load_workbook(sys.argv[1])
print(' | '.join(str(c.value) for ws in wb.worksheets for r in ws.iter_rows() for c in r if c.value is not None))`, xlPath]).toString();
  assert(/Casual PDF/.test(cells) && /quick brown fox/.test(cells), 'the .xlsx holds the page text (openpyxl)');
  assert(seen.length === before, 'Excel conversion made no server request');
  await closeHub();

  // 6. Word → PDF → Open in editor.
  panel = await openTool('Word/Excel/PowerPoint to PDF');
  await panel.getByTestId('convert-where').waitFor();
  const docxPath = join(dir, 'Letter.docx');
  await writeFile(docxPath, Buffer.from('PK\u0003\u0004 not really a docx'));
  await panel.getByTestId('convert-file').setInputFiles(docxPath);
  await panel.getByRole('button', { name: 'Convert to PDF' }).click();
  await panel.getByTestId('convert-result').waitFor();
  assert((await panel.getByTestId('convert-result').textContent()).includes('Letter.docx → Letter.pdf'), 'result names source and output');
  await panel.getByRole('button', { name: 'Open in editor' }).click();
  await panel.getByRole('button', { name: 'Opened in editor' }).waitFor();
  await closeHub();
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 15000 });
  assert(true, 'converted PDF opens in the editor');

  // 7. Cancel a slow conversion.
  mode = 'slow';
  panel = await openTool('Convert to PDF/A');
  await panel.getByTestId('convert-where').waitFor({ timeout: 10000 });
  await panel.getByRole('button', { name: 'Convert to PDF/A' }).click();
  await panel.getByTestId('tool-progress').waitFor();
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await panel.getByRole('button', { name: 'Convert to PDF/A' }).waitFor({ timeout: 3000 });
  await page.waitForTimeout(4500);
  assert(await panel.getByTestId('convert-result').count() === 0, 'Cancel stops the run; a late reply is discarded');

  // 8. Bad token → plain message.
  mode = 'unauthorized';
  await panel.getByRole('button', { name: 'Convert to PDF/A' }).click();
  const err = panel.getByRole('alert');
  await err.waitFor();
  assert(/access token/i.test(await err.textContent()), 'a 401 shows a plain message about the token');
  mode = 'ok';
  await closeHub();
  assert(errors.length === 0, `no page errors (${errors.length}) ${errors.join(' | ')}`);
} catch (e) {
  console.log('FAIL:', e?.message || e);
  failed = true;
} finally {
  await browser.close();
  app.close();
  svc.close();
}
process.exit(failed ? 1 : 0);
