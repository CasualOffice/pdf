// ESM loader hooks that let the compat / fuzz harnesses import the SDK's
// BROWSER modules (PDFium text-edit, the Rust-core wasm wrappers, OCR, signing)
// straight from source under plain Node — no bundler:
//
//  - `foo.wasm?url` / `foo.ttf?url`  → a module exporting the file:// URL
//    (Vite's `?url` suffix), so `fetch(url)` + wasm-bindgen `init()` work once
//    `install-fetch.mjs` teaches fetch about file: URLs;
//  - extensionless relative imports (`./textedit-grouping`) → `.ts` / `.tsx` /
//    `/index.ts`, the way Vite resolves them.
//
// Registered by `register.mjs` (node --import ./compat/register.mjs …).
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const URL_PREFIX = 'cpdf-asset-url:';

export async function resolve(specifier, context, next) {
  if (specifier.endsWith('?url')) {
    const r = await next(specifier.slice(0, -4), context).catch(() => null);
    const target = r?.url ?? new URL(specifier.slice(0, -4), context.parentURL).href;
    return { url: URL_PREFIX + target, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const base = new URL(specifier, context.parentURL);
    const p = fileURLToPath(base);
    if (!existsSync(p) || p.endsWith('/')) {
      for (const ext of ['.ts', '.tsx', '/index.ts']) {
        if (existsSync(p + ext)) return { url: pathToFileURL(p + ext).href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url.startsWith(URL_PREFIX)) {
    return { format: 'module', source: `export default ${JSON.stringify(url.slice(URL_PREFIX.length))};`, shortCircuit: true };
  }
  return next(url, context);
}
