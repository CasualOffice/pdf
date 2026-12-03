// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Mutation fuzz smoke over the SHIPPED JS/WASM engines: PDFium-WASM (open +
// page count + text + render, as the viewer does), pdf-lib (every pdf-lib write
// path's loader) and the Rust core wasm (security status, unlock, surgical
// redaction). Seeded → reproducible. Each case runs in a worker with a 5 s
// budget and a heap cap; a hang, a worker crash or an engine that wedges counts
// as a failure. A thrown error is the CORRECT outcome for garbage input.
//
//   node --experimental-transform-types --no-warnings \
//     --import ./tools/render-parity/compat/register.mjs \
//     tools/render-parity/compat/fuzz.ts [--iters 40] [--seed 1] [--corpus dir]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BUDGET_MS = 5000;

if (!isMainThread) {
  // ── worker: run every engine on each input it is sent ──────────────────────
  console.log = console.warn = () => {}; // pdf-lib narrates every bad object
  const SDK = join(here, '../../../packages/pdf-sdk/src');
  const te = await import(join(SDK, 'textedit-pdfium.ts'));
  const sec = await import(join(SDK, 'tools/security.ts'));
  const rcore = await import(join(SDK, 'redact-core.ts'));
  const { PDFDocument } = await import('pdf-lib');
  parentPort!.on('message', async (input: Uint8Array) => {
    const outcome: Record<string, string> = {};
    const step = async (name: string, fn: () => Promise<unknown>) => {
      try { await fn(); outcome[name] = 'ok'; } catch (e) { outcome[name] = 'error'; if (e instanceof WebAssembly.RuntimeError) outcome[name] = `TRAP ${e.message}`; }
    };
    await step('pdfium', async () => {
      const d = await te.openPdfiumDocument(input);
      try {
        for (let i = 0; i < Math.min(d.pageCount, 2); i++) { d.pageText(i); d.renderPage(i, 120); }
      } finally { d.close(); }
    });
    await step('pdf-lib', async () => { const d = await PDFDocument.load(input, { ignoreEncryption: true, throwOnInvalidObject: false }); d.getPageCount(); });
    await step('core-status', () => sec.pdfSecurity(input));
    await step('core-unlock', () => sec.unlockPdf(input, ''));
    await step('core-redact', () => rcore.redactSurgical(input, [{ pageIndex: 0, x: 0.1, y: 0.1, w: 0.5, h: 0.2 }]));
    parentPort!.postMessage(outcome);
  });
  parentPort!.postMessage('ready');
} else {
  const args = process.argv.slice(2);
  const opt = (k: string, d: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const iters = Number(opt('--iters', '25'));
  let seed = BigInt(opt('--seed', '1')) || 1n;
  const corpus = opt('--corpus', join(here, '../fixtures'));
  const files = readdirSync(corpus).filter((f) => f.endsWith('.pdf')).sort();
  const crashDir = join(here, 'fuzz-failures');

  const rnd = () => { seed ^= seed << 13n; seed ^= seed >> 7n; seed ^= seed << 17n; seed &= (1n << 64n) - 1n; return Number(seed % 2147483647n); };
  const below = (n: number) => rnd() % Math.max(1, n);
  const enc = (s: string) => new TextEncoder().encode(s);
  const splice = (b: Uint8Array, at: number, del: number, ins: Uint8Array) => { const o = new Uint8Array(b.length - del + ins.length); o.set(b.subarray(0, at)); o.set(ins, at); o.set(b.subarray(at + del), at + ins.length); return o; };
  const find = (b: Uint8Array, s: string) => Buffer.from(b).indexOf(s);

  function mutate(src: Uint8Array): [string, Uint8Array] {
    const b = src.slice();
    switch (below(9)) {
      case 0: for (let k = 0; k < 1 + below(16); k++) b[below(b.length)] ^= 1 << below(8); return ['bitflip', b];
      case 1: return ['truncate', b.slice(0, below(b.length))];
      case 2: { const i = find(b, ' 0 obj'); return ['objnum-overflow', i < 0 ? b : splice(b, i, 0, enc(['99999999999', '2147483648', '4294967296'][below(3)]))]; }
      case 3: { const i = find(b, '/Length '); return ['huge-length', i < 0 ? b : splice(b, i + 8, 0, enc('99999999999'))]; }
      case 4: { const i = find(b, '/Pages '); return ['recursive-ref', i < 0 ? b : splice(b, i, 0, enc('/Pages 1 0 R /Kids [1 0 R 2 0 R] /Parent 2 0 R '))]; }
      case 5: { const d = 1000 + below(30000); return ['deep-nesting', splice(b, below(b.length), 0, enc('['.repeat(d) + ']'.repeat(d)))]; }
      case 6: { const d = 1000 + below(20000); return ['deep-dicts', splice(b, below(b.length), 0, enc('<</A '.repeat(d) + '>>'.repeat(d)))]; }
      case 7: return ['garbage', splice(b, below(b.length), 0, Uint8Array.from({ length: 1 + below(64) }, () => below(256)))];
      default: { const a = below(b.length); const chunk = b.slice(a, a + below(512)); return ['self-splice', splice(b, below(b.length), 0, chunk)]; }
    }
  }

  /** A FlateDecode bomb: ~a few KB that inflates to 256 MB of zeros. */
  async function bomb(): Promise<Uint8Array> {
    const { deflateSync } = await import('node:zlib');
    const z = deflateSync(Buffer.alloc(256 << 20), { level: 9 });
    const head = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R>>endobj\n4 0 obj<</Length ${z.length}/Filter/FlateDecode>>stream\n`;
    return new Uint8Array(Buffer.concat([Buffer.from(head, 'latin1'), z, Buffer.from('\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n', 'latin1')]));
  }

  let worker: Worker;
  const start = () => new Promise<void>((res) => {
    worker = new Worker(fileURLToPath(import.meta.url), { execArgv: process.execArgv, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    worker.once('message', () => res());
  });
  await start();

  const failures: string[] = [];
  let cases = 0;
  const run = async (label: string, input: Uint8Array) => {
    cases++;
    const t = performance.now();
    const res = await new Promise<Record<string, string> | string>((resolve) => {
      const timer = setTimeout(() => resolve('HANG'), BUDGET_MS);
      const onMsg = (m: Record<string, string>) => { clearTimeout(timer); worker.off('error', onErr); worker.off('exit', onExit); resolve(m); };
      const onErr = (e: Error) => { clearTimeout(timer); worker.off('message', onMsg); resolve(`CRASH ${e.message}`); };
      const onExit = (c: number) => { clearTimeout(timer); worker.off('message', onMsg); resolve(`EXIT ${c}`); };
      worker.once('message', onMsg); worker.once('error', onErr); worker.once('exit', onExit);
      worker.postMessage(input);
    });
    const ms = Math.round(performance.now() - t);
    const bad = typeof res === 'string' ? res : Object.entries(res).filter(([, v]) => v.startsWith('TRAP')).map(([k, v]) => `${k} ${v}`).join(', ');
    if (bad) {
      if (!existsSync(crashDir)) mkdirSync(crashDir, { recursive: true });
      const f = join(crashDir, `${label.replace(/[^\w.-]+/g, '_')}.pdf`);
      writeFileSync(f, input);
      failures.push(`${label}: ${bad} (${ms} ms) → ${f}`);
      if (typeof res === 'string') { await worker.terminate().catch(() => {}); await start(); }
    }
  };

  await run('decompression-bomb', await bomb());
  for (const f of files) {
    const src = new Uint8Array(readFileSync(join(corpus, f)));
    for (let i = 0; i < iters; i++) {
      const [kind, m] = mutate(src);
      await run(`${f}#${i}-${kind}`, m);
    }
  }
  await worker!.terminate();
  console.log(`fuzz: ${cases} cases over ${files.length} files`);
  for (const f of failures) console.log(`FAIL ${f}`);
  console.log(`RESULT: ${failures.length ? 'FAIL' : 'PASS'}`);
  process.exit(failures.length ? 1 : 0);
}
