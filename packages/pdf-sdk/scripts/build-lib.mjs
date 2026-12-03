// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Library build for the published `@casualoffice/pdf` package.
//
//   node scripts/build-lib.mjs   (or: pnpm --filter @casualoffice/pdf build)
//
// The workspace (apps/web) consumes the SDK as TypeScript SOURCE through the
// `@casualoffice/source` export condition; this script produces what npm
// consumers get instead:
//
//   dist/<entry>.js        ESM, one per export (flat: `./tools/split` → tools-split.js)
//   dist/chunk-*.js        shared code-split chunks (lazy paths stay lazy)
//   dist/*.worker.js       self-contained module workers (no bare imports)
//   dist/assets/*          WASM (PDFium, Rust core) + bundled OFL fonts
//   dist/ort-*.wasm        onnxruntime-web runtime, next to the OCR worker
//   dist/style.css         every style the UI needs (theme tokens + viewer + AI)
//   dist/styled.js         `import '@casualoffice/pdf/styled'` = CSS auto-import
//   dist/types/**          .d.ts (tsc), import specifiers rewritten to .js
//
// Why every JS file sits flat in dist/: assets are referenced as
// `new URL('./assets/x', import.meta.url)` and workers as
// `new Worker(new URL('./x.worker.js', import.meta.url))` from whatever chunk the
// code lands in. Those literal patterns are what Vite, webpack 5, Next.js,
// Rollup and native browsers all understand, and a flat layout keeps the relative
// path valid from every chunk.
//
// Third-party dependencies are BUNDLED (only the peers react / react-dom / yjs /
// @hocuspocus/provider stay external). That keeps the package free of CJS-interop
// and Node-polyfill surprises in the host bundler (node-forge, @signpdf's Buffer)
// and lets hosts exclude it from Vite's dep pre-bundling without listing nested deps.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'src');
const dist = join(root, 'dist');
const require = createRequire(join(root, 'package.json'));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

/** Export subpath → source file. Single source of truth: the package's
 *  `@casualoffice/source` conditions (what the workspace already resolves). */
const ENTRIES = {};
for (const [sub, target] of Object.entries(pkg.exports)) {
  if (typeof target !== 'object' || !target['@casualoffice/source']) continue;
  const file = target['@casualoffice/source'];
  if (!/\.tsx?$/.test(file)) continue; // css / package.json passthroughs
  ENTRIES[entryName(sub)] = join(root, file);
}
export function entryName(sub) {
  return sub === '.' ? 'index' : sub.replace(/^\.\//, '').replace(/\//g, '-');
}

const WORKERS = {
  'ocr.worker': join(src, 'ocr/ocr.worker.ts'),
  'compress.worker': join(src, 'tools/compress.worker.ts'),
  'scan.worker': join(src, 'tools/scan.worker.ts'),
  'batch.worker': join(src, 'tools/batch.worker.ts'),
};

const PEERS = ['react', 'react-dom', 'yjs', '@hocuspocus/provider'];
const external = PEERS.flatMap((p) => [p, `${p}/*`]);

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'assets'), { recursive: true });

/** `import x from './file.ext?url'` → an import.meta.url-relative asset URL. */
const copied = new Map();
const assetUrlPlugin = {
  name: 'asset-url',
  setup(b) {
    b.onResolve({ filter: /\?url$/ }, async (args) => {
      const spec = args.path.replace(/\?url$/, '');
      const r = await b.resolve(spec, { resolveDir: args.resolveDir, kind: args.kind });
      if (r.errors.length) return { errors: r.errors };
      return { path: r.path, namespace: 'asset-url' };
    });
    b.onLoad({ filter: /.*/, namespace: 'asset-url' }, async (args) => {
      const name = basename(args.path);
      const prev = copied.get(name);
      if (prev && prev !== args.path) throw new Error(`asset name clash: ${name}`);
      if (!prev) {
        copied.set(name, args.path);
        await copyFile(args.path, join(dist, 'assets', name));
      }
      return { contents: `export default new URL('./assets/${name}', import.meta.url).href;`, loader: 'js' };
    });
  },
};

/** CSS is shipped once as dist/style.css; the JS side drops its `import './x.css'`. */
const cssStubPlugin = {
  name: 'css-stub',
  setup(b) {
    b.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'css-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({ contents: '', loader: 'js' }));
  },
};

/** `new Worker(new URL('./x.worker.ts', import.meta.url))` → the flat built file. */
const WORKER_RE = /new URL\((['"])\.{1,2}\/(?:[\w-]+\/)*([\w-]+\.worker)\.ts\1,\s*import\.meta\.url\)/g;
const workerUrlPlugin = {
  name: 'worker-url',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/].*\.tsx?$/ }, async (args) => {
      const code = await readFile(args.path, 'utf8');
      if (!code.includes('.worker.ts')) return undefined;
      const out = code.replace(WORKER_RE, (_m, _q, name) => {
        if (!WORKERS[name]) throw new Error(`unknown worker ${name} in ${args.path}`);
        return `new URL('./${name}.js', import.meta.url)`;
      });
      return { contents: out, loader: args.path.endsWith('x') ? 'tsx' : 'ts' };
    });
  },
};

const common = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  outdir: dist,
  // @signpdf (and a few transitive deps) reference Node's global `Buffer`; inject
  // the `buffer` polyfill into exactly the modules that touch it.
  inject: [join(root, 'scripts/buffer-shim.js')],
  legalComments: 'eof',
  sourcemap: true,
  logLevel: 'warning',
  metafile: true,
  plugins: [assetUrlPlugin, cssStubPlugin, workerUrlPlugin],
};

// 1. Library entries (code-split ESM, peers external).
const lib = await build({
  ...common,
  entryPoints: ENTRIES,
  splitting: true,
  external,
  chunkNames: 'chunk-[hash]',
  entryNames: '[name]',
});

// 2. Workers: fully self-contained (they run in their own global, no import map).
const workers = await build({
  ...common,
  entryPoints: WORKERS,
  splitting: false,
  entryNames: '[name]',
  external: [],
});

// 3. onnxruntime-web looks for its runtime next to the bundled worker
//    (`new URL('ort-wasm-simd-threaded.wasm', import.meta.url)`).
const ortDist = join(dirname(require.resolve('onnxruntime-web/wasm')), '.');
for (const f of ['ort-wasm-simd-threaded.wasm']) await copyFile(join(ortDist, f), join(dist, f));

// 3b. Every `new URL('<literal>', import.meta.url)` in the output is statically
//     resolved by host bundlers (webpack fails the build on a missing target), so
//     each must point at a file that ships. Dependency glue carries default paths
//     for files we place under assets/ (wasm-bindgen's `casual_pdf_core_bg.wasm`,
//     EmbedPDF's `pdfium.wasm` — both unused at runtime since we always pass the
//     URL); re-point those at the shipped copy and fail on anything unresolvable.
for (const f of await readdir(dist)) {
  if (!f.endsWith('.js')) continue;
  const p = join(dist, f);
  const code = await readFile(p, 'utf8');
  const out = code.replace(/new URL\((["'])([^"'`]+)\1,\s*import\.meta\.url\)/g, (m, q, spec) => {
    const rel = spec.replace(/^\.\//, '');
    if (existsSync(join(dist, rel))) return m;
    if (!rel.includes('/') && existsSync(join(dist, 'assets', rel))) return `new URL(${q}./assets/${rel}${q}, import.meta.url)`;
    throw new Error(`${f}: new URL(${spec}) points at a file that is not in dist/`);
  });
  // onnxruntime-web refers to ITS OWN module by its unbundled file name
  // (`new URL('ort.wasm.bundle.min.mjs', import.meta.url)`, via an aliased URL
  // constructor) to re-spawn itself as a proxy/pthread worker. Once bundled, "its
  // own module" is the worker file itself — and Turbopack fails the build trying
  // to resolve that literal. Point it at `import.meta.url` (correct + not static).
  const out2 = out.replace(/(["'])ort\.wasm\.bundle\.min\.mjs\1,\s*import\.meta\.url/g, 'import.meta.url, import.meta.url');
  if (out2 !== code) await writeFile(p, out2);
}

// 4. Stylesheet: theme tokens + viewer + AI panel, one file.
await build({
  entryPoints: { style: join(src, 'style.css'), theme: join(src, 'ui/theme.css') },
  bundle: true,
  outdir: dist,
  logLevel: 'warning',
  minify: false,
});
await writeFile(
  join(dist, 'styled.js'),
  "// Auto-import variant: the main entry plus its stylesheet.\nimport './style.css';\nexport * from './index.js';\n",
);
await writeFile(join(dist, 'styled.d.ts'), "export * from './types/index';\n");

// 5. Types.
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', join(root, 'tsconfig.build.json')], {
  stdio: 'inherit',
});
await rewriteDtsSpecifiers(join(dist, 'types'));

// 6. The headless MCP server (bin: casual-pdf-mcp) rides in the same dist.
const mcpMeta = join(dist, 'mcp-meta.json');
execFileSync(process.execPath, [join(root, 'scripts/build-mcp.mjs')], {
  stdio: 'inherit',
  env: { ...process.env, CASUAL_PDF_MCP_META: mcpMeta },
});

// 7. Licences. Everything bundled into dist/ is listed with its full licence text
//    (generated from the esbuild metafiles, so it can't drift from what ships),
//    plus the OFL font licences next to the fonts and the repo LICENSE + NOTICE.
await writeThirdPartyLicenses([lib.metafile, workers.metafile, JSON.parse(await readFile(mcpMeta, 'utf8'))]);
await rm(mcpMeta);
for (const f of await readdir(join(src, 'fonts'))) {
  if (f.endsWith('.txt')) await copyFile(join(src, 'fonts', f), join(dist, 'assets', f));
}
const repoRoot = join(root, '../..');
for (const f of ['LICENSE', 'NOTICE']) await copyFile(join(repoRoot, f), join(root, f));

// 8. Report.
const sizes = [];
for (const f of await readdir(dist)) {
  const s = await stat(join(dist, f));
  if (s.isFile() && /\.(js|css|wasm)$/.test(f)) sizes.push([f, s.size]);
}
const total = sizes.reduce((a, [, n]) => a + n, 0);
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`built ${Object.keys(ENTRIES).length} entries + ${Object.keys(WORKERS).length} workers → ${relative(process.cwd(), dist)} (${kb(total)} js/css/wasm, ${copied.size} assets)`);
for (const [f, n] of sizes.filter(([f]) => !f.startsWith('chunk-')).sort()) console.log(`  ${f.padEnd(36)} ${kb(n)}`);

async function writeThirdPartyLicenses(metafiles) {
  // node_modules/<name> or node_modules/@scope/<name> → package dir.
  const dirs = new Set();
  for (const m of metafiles) {
    for (const input of Object.keys(m.inputs)) {
      const path = input.replace(/^[\w-]+:/, '');
      const hit = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path);
      if (hit) dirs.add(hit[1]);
    }
  }
  // The PDFium wasm is copied as an asset (not a JS input), so add its package.
  dirs.add(join(root, 'node_modules/@embedpdf/pdfium'));
  const pkgs = new Map();
  for (const d of dirs) {
    const dir = d.startsWith('/') ? d : join(process.cwd(), d);
    const meta = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    if (pkgs.has(meta.name)) continue;
    const licFile = (await readdir(dir)).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
    const text = licFile ? (await readFile(join(dir, licFile), 'utf8')).trim() : '';
    let license = typeof meta.license === 'string' ? meta.license : meta.license?.type ?? '';
    if (!license && /^\s*MIT License/.test(text)) license = 'MIT (per LICENSE file)';
    if (!license) throw new Error(`${meta.name}: no licence metadata — check it before shipping`);
    if (meta.name === 'node-forge') license += ' — used under BSD-3-Clause';
    if (/GPL/i.test(license) && !/^\(?MIT|BSD|Apache/i.test(license)) throw new Error(`${meta.name}: ${license} is not allowed (decision #4)`);
    pkgs.set(meta.name, { version: meta.version, license, text, repo: meta.repository?.url ?? meta.repository ?? '' });
  }
  const names = [...pkgs.keys()].sort();
  let md = `# Third-party licences\n\n` +
    `\`@casualoffice/pdf\` is Apache-2.0 (see LICENSE and NOTICE). Its \`dist/\` bundles the\n` +
    `following third-party code (generated at build time from the bundler metafile):\n\n` +
    `| Package | Version | Licence |\n|---|---|---|\n` +
    names.map((n) => `| ${n} | ${pkgs.get(n).version} | ${pkgs.get(n).license} |`).join('\n') +
    `\n\nNot from npm:\n\n` +
    `- **Adobe Spectrum 2 workflow icons** (path data in the UI chunk) — Copyright 2015-2024 Adobe, Apache-2.0.\n` +
    `- **Bundled fonts** \`dist/assets/{Arimo,Carlito,Tinos,Cousine,Caladea}*.ttf\` — SIL Open Font License 1.1;\n` +
    `  licence texts in \`dist/assets/OFL*.txt\`.\n` +
    `- **casual_pdf_core_bg.wasm** — the Casual PDF Rust core (Apache-2.0), built with lopdf (MIT).\n` +
    `- **pdfium.wasm** — PDFium (BSD-3-Clause / Apache-2.0) as built by @embedpdf/pdfium (MIT).\n` +
    `- **ort-wasm-simd-threaded.wasm** — ONNX Runtime Web (MIT).\n\n` +
    `Fetched at runtime, not bundled: PaddleOCR PP-OCRv5 models (Apache-2.0, on first OCR use) and\n` +
    `Google Fonts / Noto (OFL-1.1, only when a document being edited uses them).\n\n---\n`;
  for (const n of names) {
    const p = pkgs.get(n);
    md += `\n## ${n}@${p.version} — ${p.license}\n\n${p.repo ? `${p.repo}\n\n` : ''}${p.text ? '```\n' + p.text + '\n```\n' : '(no licence file in the package; see its repository)\n'}`;
  }
  await writeFile(join(root, 'THIRD_PARTY_LICENSES.md'), md);
}

/** tsc keeps `./x.ts` specifiers (allowImportingTsExtensions); consumers without
 *  that flag would choke, so point them at the sibling .js/.d.ts instead. */
async function rewriteDtsSpecifiers(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await rewriteDtsSpecifiers(p);
    else if (e.name.endsWith('.d.ts')) {
      const code = await readFile(p, 'utf8');
      const out = code.replace(/((?:from|import)\s*\(?\s*['"])(\.{1,2}\/[^'"]+?)\.tsx?(['"])/g, '$1$2.js$3');
      if (out !== code) await writeFile(p, out);
    }
  }
}
