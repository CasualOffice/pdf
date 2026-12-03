// Unit tests for the self-hosted conversion API (services/convert): auth, CORS,
// size limits, routing to Gotenberg / veraPDF / LibreOffice (upstreams faked),
// the SSRF guard, plain-language errors, and no file names leaking upstream.
// Run: node --experimental-transform-types --test tools/render-parity/verify-convert-service.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHandler, capabilities } from '../../services/convert/src/app.ts';
import { loadConfig } from '../../services/convert/src/config.ts';
import { buildToPdf, buildPdfA } from '../../services/convert/src/gotenberg.ts';
import { checkUrl, isPrivateAddress } from '../../services/convert/src/url-guard.ts';
import { sofficeArgs } from '../../services/convert/src/office.ts';

const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF');
const TOKEN = 'test-token-123';

interface Upstream { url: string; form?: FormData; headers?: HeadersInit }
const upstream: Upstream[] = [];
let gotenbergReply: () => Response = () => new Response(PDF, { headers: { 'content-type': 'application/pdf' } });
const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  upstream.push({ url, form: init?.body as FormData, headers: init?.headers });
  if (url.endsWith('/health') || url.endsWith('/api/info')) return new Response('{}');
  if (url.includes('/api/validate/')) return Response.json({ report: { jobs: [{ validationResult: [{ compliant: true, profileName: 'PDF/A-2B', details: { ruleSummaries: [] } }] }] } });
  return gotenbergReply();
}) as typeof fetch;

const officeCalls: string[] = [];
const cfg = loadConfig({ CONVERT_TOKEN: TOKEN, CONVERT_CORS_ORIGINS: 'https://editor.test', CONVERT_MAX_MB: '1', GOTENBERG_URL: 'http://gb:3000', VERAPDF_URL: 'http://vp:8080' });
const handler = createHandler(cfg, {
  fetch: fakeFetch,
  runOffice: async (pdf, target) => { officeCalls.push(target); return new TextEncoder().encode(`PK-${target}-${pdf.length}`); },
  lookup: async (host) => [{ address: host === 'internal.example' ? '10.0.0.5' : '93.184.216.34', family: 4 }],
  openapi: async () => '{"openapi":"3.1.0"}',
});
const server: Server = createServer((req, res) => { void handler(req, res); });
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const auth = { Authorization: `Bearer ${TOKEN}` };
function form(fields: Record<string, string | { name: string; bytes: Uint8Array }>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'string') f.append(k, v);
    else f.append(k, new Blob([v.bytes as BlobPart]), v.name);
  }
  return f;
}
const post = (path: string, body: FormData | string, headers: Record<string, string> = auth) =>
  fetch(base + path, { method: 'POST', body, headers: typeof body === 'string' ? { ...headers, 'content-type': 'application/json' } : headers });

test('config refuses to start without a token (unless dev mode)', () => {
  assert.throws(() => loadConfig({}), /CONVERT_TOKEN/);
  assert.equal(loadConfig({ CONVERT_ALLOW_NO_AUTH: '1' }).token, '');
  assert.equal(cfg.maxBytes, 1024 * 1024);
});

test('health + openapi need no token; everything under /v1 does', async () => {
  const h = await fetch(`${base}/health`);
  assert.equal(h.status, 200);
  const hj = await h.json();
  assert.deepEqual(hj.services, { gotenberg: true, verapdf: true, office: true });
  assert.equal(h.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(`${base}/openapi.json`)).status, 200);
  const no = await fetch(`${base}/v1/capabilities`);
  assert.equal(no.status, 401);
  assert.equal((await no.json()).error.code, 'unauthorized');
  assert.equal((await fetch(`${base}/v1/capabilities`, { headers: { Authorization: 'Bearer wrong-token-xyz' } })).status, 401);
  const caps = await (await fetch(`${base}/v1/capabilities`, { headers: auth })).json();
  assert.deepEqual(caps, capabilities(cfg, { runOffice: async () => new Uint8Array() }));
  assert.deepEqual(caps.fromPdf, ['docx', 'pptx']);
});

test('CORS: only the configured editor origin, with a preflight', async () => {
  const pre = await fetch(`${base}/v1/to-pdf`, { method: 'OPTIONS', headers: { Origin: 'https://editor.test', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://editor.test');
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /Authorization/);
  const other = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.test' } });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});

test('to-pdf: Office → LibreOffice route, Markdown → Chromium template; file names not forwarded', async () => {
  upstream.length = 0;
  const r = await post('/v1/to-pdf', form({ file: { name: 'Salaries 2026 (confidential).docx', bytes: new Uint8Array([1, 2, 3]) }, pdfa: '2b' }));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), PDF);
  const up = upstream.at(-1)!;
  assert.equal(up.url, 'http://gb:3000/forms/libreoffice/convert');
  assert.equal((up.form!.get('files') as File).name, 'document.docx');
  assert.equal(up.form!.get('pdfa'), 'PDF/A-2b');

  await post('/v1/to-pdf', form({ file: { name: 'notes.md', bytes: new TextEncoder().encode('# Hi') } }));
  const md = upstream.at(-1)!;
  assert.equal(md.url, 'http://gb:3000/forms/chromium/convert/markdown');
  const files = md.form!.getAll('files') as File[];
  assert.deepEqual(files.map((f) => f.name), ['index.html', 'document.md']);
  assert.match(await files[0].text(), /\{\{ toHTML "document\.md" \}\}/);

  const bad = await post('/v1/to-pdf', form({ file: { name: 'virus.exe', bytes: new Uint8Array([1]) } }));
  assert.equal(bad.status, 415);
  assert.match((await bad.json()).error.message, /can’t be converted/);
});

test('size limit → 413 with a plain message; nothing is sent upstream', async () => {
  upstream.length = 0;
  const big = new Uint8Array(1024 * 1024 + 200 * 1024);
  const r = await post('/v1/to-pdf', form({ file: { name: 'big.docx', bytes: big } }));
  assert.equal(r.status, 413);
  assert.match((await r.json()).error.message, /larger than this server allows/);
  assert.equal(upstream.length, 0);
});

test('pdfa + validate + from-pdf routes', async () => {
  const a = await post('/v1/pdfa', form({ file: { name: 'x.pdf', bytes: PDF }, level: '3b' }));
  assert.equal(a.status, 200);
  assert.equal(upstream.at(-1)!.url, 'http://gb:3000/forms/pdfengines/convert');
  assert.equal(upstream.at(-1)!.form!.get('pdfa'), 'PDF/A-3b');
  assert.equal((await post('/v1/pdfa', form({ file: { name: 'x.pdf', bytes: PDF }, level: '9z' }))).status, 400);
  const notPdf = await post('/v1/pdfa', form({ file: { name: 'x.pdf', bytes: new TextEncoder().encode('hello') } }));
  assert.equal(notPdf.status, 415);
  assert.equal((await notPdf.json()).error.code, 'not_pdf');

  const v = await post('/v1/validate', form({ file: { name: 'x.pdf', bytes: PDF }, profile: 'ua1' }));
  assert.equal(v.status, 200);
  assert.equal(upstream.at(-1)!.url, 'http://vp:8080/api/validate/ua1');
  assert.equal((await v.json()).report.jobs[0].validationResult[0].compliant, true);
  assert.equal((await post('/v1/validate', form({ file: { name: 'x.pdf', bytes: PDF }, profile: '../etc' }))).status, 400);

  const w = await post('/v1/from-pdf', form({ file: { name: 'x.pdf', bytes: PDF }, to: 'docx' }));
  assert.equal(w.status, 200);
  assert.equal(await w.text(), `PK-docx-${PDF.length}`);
  assert.match(w.headers.get('content-type') ?? '', /wordprocessingml/);
  const x = await post('/v1/from-pdf', form({ file: { name: 'x.pdf', bytes: PDF }, to: 'xlsx' }));
  assert.equal(x.status, 415);
  assert.match((await x.json()).error.message, /on your device/);
  assert.deepEqual(officeCalls, ['docx']);
});

test('url-to-pdf: public pages only (SSRF guard)', async () => {
  const ok = await post('/v1/url-to-pdf', JSON.stringify({ url: 'https://example.com/a' }));
  assert.equal(ok.status, 200);
  assert.equal(upstream.at(-1)!.url, 'http://gb:3000/forms/chromium/convert/url');
  assert.equal(upstream.at(-1)!.form!.get('url'), 'https://example.com/a');
  for (const u of ['http://127.0.0.1:8090/health', 'http://internal.example/', 'http://localhost/', 'file:///etc/passwd', 'http://[::1]/', 'http://169.254.169.254/latest']) {
    const r = await post('/v1/url-to-pdf', JSON.stringify({ url: u }));
    assert.equal(r.status, 400, u);
    assert.equal((await r.json()).error.code, 'bad_url');
  }
  assert.ok(isPrivateAddress('192.168.1.1') && isPrivateAddress('::ffff:10.1.2.3') && isPrivateAddress('fd00::1'));
  assert.ok(!isPrivateAddress('8.8.8.8'));
  await checkUrl('http://10.0.0.1/', { allowPrivate: true, lookup: async () => [] });
});

test('upstream failures become plain errors (never raw stack traces)', async () => {
  gotenbergReply = () => new Response('LibreOffice failed: some internal detail', { status: 500 });
  const r = await post('/v1/to-pdf', form({ file: { name: 'a.docx', bytes: new Uint8Array([1]) } }));
  assert.equal(r.status, 422);
  assert.equal((await r.json()).error.code, 'conversion_failed');
  gotenbergReply = () => new Response('', { status: 503 });
  const t = await post('/v1/to-pdf', form({ file: { name: 'a.docx', bytes: new Uint8Array([1]) } }));
  assert.equal(t.status, 504);
  gotenbergReply = () => { throw new TypeError('connect ECONNREFUSED'); };
  const d = await post('/v1/to-pdf', form({ file: { name: 'a.docx', bytes: new Uint8Array([1]) } }));
  assert.equal(d.status, 502);
  assert.match((await d.json()).error.message, /Gotenberg/);
  gotenbergReply = () => new Response(PDF);
  const empty = await post('/v1/to-pdf', form({ pdfa: '2b' }));
  assert.equal(empty.status, 400);
});

test('request builders + soffice args', () => {
  assert.equal(buildToPdf({ name: 'x.CSV', bytes: new Uint8Array() }).path, '/forms/libreoffice/convert');
  assert.equal(buildToPdf({ name: 'page.htm', bytes: new Uint8Array() }).path, '/forms/chromium/convert/html');
  assert.throws(() => buildToPdf({ name: 'x.zip', bytes: new Uint8Array() }), RangeError);
  assert.equal(buildPdfA(PDF, '1b').form.get('pdfa'), 'PDF/A-1b');
  const args = sofficeArgs('pptx', '/tmp/p', '/tmp/o', '/tmp/in.pdf');
  assert.ok(args.includes('--infilter=impress_pdf_import'));
  assert.equal(args[0], '-env:UserInstallation=file:///tmp/p');
});
