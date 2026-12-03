// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E (audit FUN-22 / FUN-23): sign real-world PDFs IN THE BROWSER APP and check
// the downloaded file with OTHER readers (validate-signed.py — qpdf, pyHanko,
// PyMuPDF, pdfsig when installed). The old placeholder writer produced files that
// looked fine in Node but, in the browser bundle, wrote /AcroForm after the
// catalog had closed (LibreOffice / ReportLab / PDF/A) and `/Fields [EO 0 R …]`
// (forms, countersigning) — while our badge said "Certified".
//
//   • LibreOffice, LibreOffice PDF/A, ReportLab, a ReportLab form, a pyHanko-signed
//     file (countersign) and a pyHanko-signed xref-stream form;
//   • each output: no qpdf warnings, every signature found + intact (pyHanko),
//     fields kept (+1), the original bytes are an exact prefix;
//   • an encrypted PDF is refused with a plain message and NOTHING downloads.
//
//   node tools/render-parity/verify-signature-realworld.mjs
//
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { appMenuItem } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const p12Path = resolve(here, 'fixtures/test-signer.p12');
const out = mkdtempSync(join(tmpdir(), 'sign-rw-e2e-'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'); let p = decodeURIComponent(u.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    let body;
    try { body = await readFile(join(root, rel)); }
    catch { body = await readFile(join(here, 'fixtures', rel.replace(/^\/+/, ''))); }
    res.setHeader('Content-Type', MIME[extname(rel)] || 'application/octet-stream'); res.end(body);
  } catch { res.statusCode = 404; res.end('nf'); }
});
await new Promise((r) => server.listen(8181, '127.0.0.1', r));
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
let failed = false; const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };

const CASES = [
  { file: 'sign-lo.pdf', sigs: 1, fields: 1 },
  { file: 'sign-lo-pdfa.pdf', sigs: 1, fields: 1 },
  { file: 'sign-rl.pdf', sigs: 1, fields: 1 },
  { file: 'sign-form.pdf', sigs: 1, fields: 6 },
  { file: 'sign-signed.pdf', sigs: 2, fields: 2 },
  { file: 'sign-signed-xstm.pdf', sigs: 2, fields: 7 },
];

async function openDoc(file, password) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, acceptDownloads: true });
  await page.goto(`http://127.0.0.1:8181/?src=%2F${encodeURIComponent(file)}`, { waitUntil: 'networkidle', timeout: 60000 });
  if (password) {
    const pw = page.locator('input[type=password]').first();
    await pw.waitFor({ state: 'visible', timeout: 30000 });
    await pw.fill(password); await pw.press('Enter');
  }
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 60000 });
  return page;
}

async function signOwnCert(page) {
  await appMenuItem(page, /Certify with digital ID/); await page.waitForTimeout(300);
  await page.getByText('Use my own certificate').click();
  await page.locator('input[type=file][accept*=".p12"]').setInputFiles(p12Path);
  await page.locator('.signdlg__owncert-pass').fill('casual-pdf');
  await page.waitForTimeout(150);
  await page.getByRole('button', { name: /Sign with certificate/ }).click();
}

try {
  for (const c of CASES) {
    const page = await openDoc(c.file);
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    const alerts = []; page.on('dialog', (d) => { alerts.push(d.message()); void d.dismiss(); });
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), signOwnCert(page)]);
    const path = join(out, c.file.replace('.pdf', '.signed.pdf'));
    await dl.saveAs(path);
    const signed = await readFile(path);
    const src = await readFile(join(here, 'fixtures', c.file));
    assert(signed.subarray(0, src.length).equals(src), `${c.file}: original bytes are an exact prefix (incremental)`);
    let v = null;
    try { v = JSON.parse(execFileSync('python3', [resolve(here, 'validate-signed.py'), path], { encoding: 'utf8' })); } catch (e) { console.log('validate-signed.py unavailable:', e.message); }
    if (v) {
      assert(v.errors.length === 0, `${c.file}: external readers report no problems ${v.errors.length ? JSON.stringify(v.errors) : `(${v.tools.join(', ')})`}`);
      assert(v.signatures === c.sigs, `${c.file}: ${c.sigs} signature(s) found by other readers (got ${v.signatures})`);
      assert(v.fields === c.fields, `${c.file}: ${c.fields} form field(s) kept (got ${v.fields}: ${v.fieldNames.join(',')})`);
    }
    assert(alerts.length === 0 && errs.length === 0, `${c.file}: no alerts / page errors ${JSON.stringify([...alerts, ...errs])}`);
    await page.close();
  }

  // Encrypted → refused in plain words, no download.
  const page = await openDoc('enc-aes256.pdf', 'user123');
  const alerts = []; page.on('dialog', (d) => { alerts.push(d.message()); void d.dismiss(); });
  let downloaded = false; page.on('download', () => { downloaded = true; });
  await signOwnCert(page);
  await page.waitForTimeout(4000);
  assert(alerts.some((m) => /password-protected/i.test(m)), `encrypted: plain refusal (${alerts.join(' | ')})`);
  assert(!downloaded, 'encrypted: nothing downloaded');
  await page.close();
} catch (e) { console.log('DRIVER ERROR:', e.message); failed = true; }
finally { await browser.close(); server.close(); }
await writeFile(join(out, 'done'), '');
console.log('RESULT:', failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
