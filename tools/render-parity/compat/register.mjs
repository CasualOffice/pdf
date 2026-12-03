// `node --import ./tools/render-parity/compat/register.mjs …` — wires the SDK's
// browser modules for Node: the `?url` / extensionless resolver hooks, a fetch
// that reads file: URLs (wasm, bundled fonts), and offline font stand-ins for
// the jsdelivr Google/Noto font fetches (the vendored test subsets).
import { register } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

register('./node-hooks.mjs', import.meta.url);

const fixtures = new URL('../fixtures/', import.meta.url);
const realFetch = globalThis.fetch;
const TYPES = { wasm: 'application/wasm', ttf: 'font/ttf', otf: 'font/otf', onnx: 'application/octet-stream' };

globalThis.fetch = async (input, init) => {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (href.startsWith('file:')) {
    const body = await readFile(fileURLToPath(href));
    const ext = href.split('.').pop();
    return new Response(body, { headers: { 'content-type': TYPES[ext] ?? 'application/octet-stream' } });
  }
  // Offline fonts: any CDN font request gets the vendored OFL test subsets
  // (Latin → Roboto subset, CJK → Noto Sans CJK subset). The harness never
  // depends on the network.
  if (/cdn\.jsdelivr\.net\/.*\.(ttf|otf)/i.test(href)) {
    const cjk = /SC|CJK|JP|KR|TC/.test(href);
    const body = await readFile(new URL(cjk ? 'noto-cjk-test.ttf' : 'roboto-latin-test.ttf', fixtures));
    return new Response(body, { headers: { 'content-type': 'font/ttf' } });
  }
  return realFetch(input, init);
};

// The signing vault persists the self-signed identity in localStorage.
if (!globalThis.localStorage) {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}
