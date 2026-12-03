// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// SDK consumer smoke test — proves the PACKED @casualoffice/pdf tarball works the
// way a third party installs it, in three real toolchains:
//
//   vite     Vite 7 + React 18           (vite build → static)
//   next     Next.js 16 app router, React 19, client component (next build → next start)
//   webpack  webpack 5 + React 18         (webpack --mode production → static)
//
// For each: copy the template + the shared Demo.jsx into a throwaway dir, install
// the tarball from npm-style `file:` (no workspace links), build, serve, then drive
// it with Playwright: the editor renders page 1 of sample.pdf AND the lazy
// /sign + /verify subpaths sign and cryptographically verify the document.
// Also asserts every entry is importable in plain Node (SSR-safe module scope).
//
//   node tools/sdk-consumers/run.mjs --tarball <pkg.tgz> [--work <dir>] [--only vite,next] [--port 8460]
//
// Needs network (npm install) and playwright-core (tools/render-parity deps).
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';

import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []),
);
if (!args.tarball) throw new Error('--tarball <path to casualoffice-pdf-x.y.z.tgz> is required');
const tarball = resolve(args.tarball);
const work = resolve(args.work ?? join(tmpdir(), 'casual-pdf-sdk-consumers'));
const only = (args.only ?? 'vite,next,webpack').split(',');
const basePort = Number(args.port ?? 8460);
const require = createRequire(join(here, '../render-parity/package.json'));
const { chromium } = require('playwright-core');

const APPS = {
  vite: { demoDir: 'src', out: 'dist', serve: 'static' },
  webpack: { demoDir: 'src', out: 'dist', serve: 'static' },
  next: { demoDir: 'app', out: '.next/static', serve: 'next' },
};

const sh = (cmd, argv, cwd, env = {}) =>
  execFileSync(cmd, argv, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });

const results = [];
let failed = false;
const browser = await chromium.launch({ headless: true });
try {
  for (const [i, name] of only.entries()) {
    const app = APPS[name];
    if (!app) throw new Error(`unknown app ${name}`);
    const dir = join(work, name);
    console.log(`\n=== ${name} → ${dir}`);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await cp(join(here, name), dir, { recursive: true });
    await cp(join(here, 'shared/Demo.jsx'), join(dir, app.demoDir, 'Demo.jsx'));
    const pub = join(dir, 'public');
    await mkdir(pub, { recursive: true });
    await cp(join(here, '../render-parity/fixtures/sample.pdf'), join(pub, 'sample.pdf'));
    const pkgPath = join(dir, 'package.json');
    await writeFile(pkgPath, (await readFile(pkgPath, 'utf8')).replace('__TARBALL__', tarball));

    sh('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], dir);
    if (name === 'vite') {
      // Plain-Node import of every entry: module scope must not touch window/document.
      const pkg = JSON.parse(await readFile(join(dir, 'node_modules/@casualoffice/pdf/package.json'), 'utf8'));
      // (`./styled` imports a .css file — a bundler concern, so it's skipped here.)
      const subs = Object.keys(pkg.exports).filter((s) => !s.endsWith('.css') && s !== './package.json' && s !== './styled');
      const code = `for (const s of ${JSON.stringify(subs)}) { await import(s === '.' ? '@casualoffice/pdf' : '@casualoffice/pdf' + s.slice(1)); } console.log('node-import ok: ${subs.length} entries');`;
      try {
        sh(process.execPath, ['--input-type=module', '-e', code], dir);
        results.push({ app: 'node (SSR import)', ok: true, note: `${subs.length} entries` });
      } catch {
        failed = true;
        results.push({ app: 'node (SSR import)', ok: false });
      }
    }
    const t0 = Date.now();
    sh('npm', ['run', 'build'], dir, { NEXT_TELEMETRY_DISABLED: '1' });
    const buildMs = Date.now() - t0;
    if (name === 'webpack') await cp(join(pub, 'sample.pdf'), join(dir, 'dist/sample.pdf'));

    const port = basePort + i;
    const stop = app.serve === 'next' ? await serveNext(dir, port) : await serveStatic(join(dir, app.out), port);
    try {
      const r = await drive(`http://127.0.0.1:${port}/`);
      const sizes = await measure(join(dir, app.out));
      results.push({ app: name, ok: r.ok, note: r.note, buildMs, ...sizes });
      if (!r.ok) failed = true;
    } finally {
      await stop();
    }
  }
} finally {
  await browser.close();
}

console.log('\n=== SDK consumer smoke results');
for (const r of results) {
  const size = r.jsRaw != null
    ? ` js ${kb(r.jsRaw)} (gzip ${kb(r.jsGz)}) · css ${kb(r.css)} · wasm ${kb(r.wasm)} · fonts ${kb(r.fonts)} · build ${(r.buildMs / 1000).toFixed(1)}s`
    : '';
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.app.padEnd(18)} ${r.note ?? ''}${size}`);
}
await writeFile(join(work, 'results.json'), JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);

async function drive(url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    // Page 1 rendered by PDFium-WASM (the engine worker + the shipped pdfium.wasm).
    await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 60000 });
    const imgOk = await page.locator('.cpdf__viewport img').first().evaluate((img) => img.naturalWidth > 100);
    // Lazy subpaths: /sign (node-forge + @signpdf + Buffer shim) and /verify.
    await page.click('#sign-verify');
    await page.waitForFunction(() => document.querySelector('#verify-result')?.textContent, null, { timeout: 60000 });
    const verdict = await page.locator('#verify-result').textContent();
    await page.click('#run-tools');
    await page.waitForFunction(() => document.querySelector('#tools-result')?.textContent, null, { timeout: 60000 });
    const toolsOut = await page.locator('#tools-result').textContent();
    // The stylesheet applied (viewer chrome is styled, not raw HTML).
    const styled = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim() !== '');
    const fatal = errors.filter((e) => !/favicon/.test(e));
    const ok = imgOk && verdict === 'valid:Smoke Test' && toolsOut === 'wasm=true worker=true font=true' && styled && fatal.length === 0;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${url}: page1=${imgOk} verify=${verdict} tools=${toolsOut} css=${styled}${fatal.length ? `\n  ${fatal.join('\n  ')}` : ''}`);
    return { ok, note: `render=${imgOk} sign+verify=${verdict} ${toolsOut} css=${styled}${fatal.length ? ` errors=${fatal.length}` : ''}` };
  } catch (e) {
    console.log(`FAIL ${url}: ${e.message}\n  ${errors.join('\n  ')}`);
    await page.screenshot({ path: join(work, `fail-${new URL(url).port}.png`) }).catch(() => {});
    return { ok: false, note: e.message.split('\n')[0] };
  } finally {
    await page.close();
  }
}

async function measure(dir) {
  const out = { jsRaw: 0, jsGz: 0, css: 0, wasm: 0, fonts: 0 };
  async function walk(d) {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        const ext = extname(e.name);
        if (ext === '.js' || ext === '.mjs') {
          const buf = await readFile(p);
          out.jsRaw += buf.length;
          out.jsGz += gzipSync(buf).length;
        } else if (ext === '.css') out.css += (await stat(p)).size;
        else if (ext === '.wasm') out.wasm += (await stat(p)).size;
        else if (ext === '.ttf') out.fonts += (await stat(p)).size;
      }
    }
  }
  await walk(dir);
  return out;
}

function kb(n) {
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${(n / 1024).toFixed(0)} KB`;
}

async function serveStatic(root, port) {
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.ttf': 'font/ttf', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    try {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
      const body = await readFile(file);
      res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
      res.end(body);
    } catch {
      res.statusCode = 404;
      res.end('not found');
    }
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return () => new Promise((r) => server.close(r));
}

async function serveNext(dir, port) {
  const bin = join(dir, 'node_modules/next/dist/bin/next');
  const child = spawn(process.execPath, [bin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('next start timed out')), 60000);
    child.stdout.on('data', (d) => {
      process.stdout.write(d);
      if (/ready|started server|Local:/i.test(String(d))) {
        clearTimeout(t);
        res();
      }
    });
    child.on('exit', (c) => rej(new Error(`next start exited ${c}`)));
  });
  return async () => {
    child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r)));
  };
}

