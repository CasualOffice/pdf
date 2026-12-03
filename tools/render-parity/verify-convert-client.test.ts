// Unit tests for the conversion client (packages/pdf-sdk/src/convert): service
// request building + error mapping, backend selection (desktop vs server),
// the veraPDF report normaliser (real veraPDF 1.30.4 JSON fixtures), and the
// on-device PDF → Excel grid + .xlsx writer (read back with openpyxl).
// Run: node --experimental-transform-types --test tools/render-parity/verify-convert-client.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  serviceRequest, serviceBackend, probeService, normalizeServiceUrl, desktopBackend, probeDesktop, pickBackend, ConvertError,
  type ServiceCapabilities, type DeskConvertBridge,
} from '../../packages/pdf-sdk/src/convert/backend.ts';
import { normalizeVeraPdf, compareClauses, describeLocation } from '../../packages/pdf-sdk/src/convert/report.ts';
import { layoutGrid, buildXlsx, toCellValue, columnName } from '../../packages/pdf-sdk/src/convert/xlsx.ts';
import { familyOf, TO_PDF_ACCEPT } from '../../packages/pdf-sdk/src/convert/formats.ts';

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const CAPS: ServiceCapabilities = { toPdf: ['docx', 'md', 'html'], urlToPdf: true, fromPdf: ['docx', 'pptx'], pdfa: ['1b', '2b', '3b'], validate: ['auto', '2b', 'ua1'], maxBytes: 1e6, timeoutMs: 1000 };
const PDF = new TextEncoder().encode('%PDF-1.7\n%%EOF');

test('normalizeServiceUrl accepts bare hosts and strips trailing slashes', () => {
  assert.equal(normalizeServiceUrl('convert.example.com:8090/'), 'https://convert.example.com:8090');
  assert.equal(normalizeServiceUrl('http://localhost:8090/api/'), 'http://localhost:8090/api');
  assert.equal(normalizeServiceUrl('  '), null);
  assert.equal(normalizeServiceUrl('ftp://x'), null);
});

test('serviceRequest builds the API calls (auth, paths, multipart fields)', async () => {
  const cfg = { url: 'https://conv.test/', token: 's3cret' };
  const caps = serviceRequest(cfg, { op: 'capabilities' });
  assert.equal(caps.url, 'https://conv.test/v1/capabilities');
  assert.equal((caps.init.headers as Record<string, string>).Authorization, 'Bearer s3cret');

  const toPdf = serviceRequest(cfg, { op: 'to-pdf', file: { name: 'Quarterly Report (final).DOCX', bytes: new Uint8Array([1, 2]) }, pdfa: '2b' });
  assert.equal(toPdf.url, 'https://conv.test/v1/to-pdf');
  const f = toPdf.init.body as FormData;
  assert.equal((f.get('file') as File).name, 'document.docx', 'the user’s file name is not sent');
  assert.equal(f.get('pdfa'), '2b');

  const from = serviceRequest(cfg, { op: 'from-pdf', pdf: PDF, to: 'pptx' }).init.body as FormData;
  assert.equal(from.get('to'), 'pptx');
  assert.equal(serviceRequest(cfg, { op: 'pdfa', pdf: PDF, level: '1b' }).url, 'https://conv.test/v1/pdfa');
  assert.equal((serviceRequest(cfg, { op: 'pdfa', pdf: PDF, level: '1b' }).init.body as FormData).get('level'), '1b');
  assert.equal((serviceRequest(cfg, { op: 'validate', pdf: PDF, profile: 'ua1' }).init.body as FormData).get('profile'), 'ua1');
  const url = serviceRequest({ url: 'conv.test' }, { op: 'url-to-pdf', url: 'https://example.com' });
  assert.equal(url.init.body, JSON.stringify({ url: 'https://example.com' }));
  assert.equal((url.init.headers as Record<string, string>).Authorization, undefined, 'no token → no header');
});

test('serviceBackend maps responses and failures to plain ConvertErrors', async () => {
  const calls: string[] = [];
  let reply: () => Response | Promise<Response> = () => new Response(PDF);
  const fake = (async (u: string) => { calls.push(u); return reply(); }) as unknown as typeof fetch;
  const b = serviceBackend({ url: 'https://conv.test', token: 't' }, CAPS, fake);
  assert.equal(b.label, 'your conversion server at conv.test');
  const phases: string[] = [];
  assert.deepEqual(await b.toPdfA(PDF, '2b', { onPhase: (p) => phases.push(p) }), PDF);
  assert.deepEqual(phases, ['sending', 'receiving']);

  reply = () => new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'bad token' } }), { status: 401 });
  await assert.rejects(b.toPdfA(PDF, '2b'), (e: ConvertError) => e.code === 'unauthorized');
  reply = () => new Response('<html>nginx</html>', { status: 413 });
  await assert.rejects(b.toPdfA(PDF, '2b'), (e: ConvertError) => e.code === 'too_large' && /larger/.test(e.message));
  reply = () => new Response(JSON.stringify({ error: { code: 'conversion_failed', message: 'The file could not be converted.' } }), { status: 422 });
  await assert.rejects(b.fromPdf(PDF, 'docx'), (e: ConvertError) => e.code === 'conversion_failed' && e.message === 'The file could not be converted.');
  reply = () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(b.toPdfA(PDF, '2b'), (e: ConvertError) => e.code === 'unreachable' && /conv\.test/.test(e.message) && /CORS/.test(e.message));
  const ac = new AbortController();
  ac.abort();
  reply = () => { throw new DOMException('aborted', 'AbortError'); };
  await assert.rejects(b.toPdfA(PDF, '2b', { signal: ac.signal }), (e: ConvertError) => e.code === 'cancelled');

  assert.ok(b.supports('to-pdf', 'docx'));
  assert.ok(!b.supports('to-pdf', 'exe'));
  assert.ok(b.supports('validate', 'ua1'));
  assert.ok(!b.supports('from-pdf', 'xlsx'));
});

test('probeService: unset, ok, unauthorized, unreachable', async () => {
  assert.equal((await probeService({ url: '' })).state, 'unset');
  const ok = await probeService({ url: 'conv.test' }, (async () => Response.json(CAPS)) as unknown as typeof fetch);
  assert.equal(ok.state, 'ok');
  const unauth = await probeService({ url: 'conv.test' }, (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch);
  assert.ok(unauth.state === 'error' && unauth.error.code === 'unauthorized');
  const down = await probeService({ url: 'conv.test' }, (async () => { throw new TypeError('x'); }) as unknown as typeof fetch);
  assert.ok(down.state === 'error' && down.error.code === 'unreachable');
});

test('desktop backend: LibreOffice capabilities, args to the bridge, and preference over the server', async () => {
  const seen: unknown[] = [];
  const bridge: DeskConvertBridge = {
    convertInfo: async () => ({ available: true, version: '24.8.4.2', pdfa: true }),
    convert: async (bytes, from, to, opts) => { seen.push([bytes.length, from, to, opts]); return PDF; },
  };
  const st = await probeDesktop(bridge);
  assert.equal(st.state, 'ok');
  const d = desktopBackend(bridge, (st as { info: never }).info);
  assert.equal(d.label, 'this device (LibreOffice 24.8.4.2)');
  await d.toPdf({ name: 'a.xlsx', bytes: new Uint8Array(3) });
  await d.toPdfA(PDF, '3b');
  assert.deepEqual(seen, [[3, 'xlsx', 'pdf', { pdfa: undefined }], [PDF.length, 'pdf', 'pdfa', { pdfa: '3b' }]]);
  assert.ok(!d.supports('validate'), 'validation needs veraPDF (server)');
  assert.ok(!d.supports('to-pdf', 'md'), 'Markdown needs Chromium (server)');
  const s = serviceBackend({ url: 'conv.test' }, CAPS, (async () => new Response(PDF)) as unknown as typeof fetch);
  assert.equal(pickBackend([d, s], 'to-pdf', 'docx'), d, 'this device first');
  assert.equal(pickBackend([d, s], 'to-pdf', 'md'), s, 'falls back to the server');
  assert.equal(pickBackend([d, s], 'validate'), s);
  assert.equal(pickBackend([d, null], 'validate'), null);

  assert.deepEqual(await probeDesktop(undefined), { state: 'web' });
  assert.deepEqual(await probeDesktop({ ...bridge, convertInfo: async () => false }), { state: 'no-command' });
  assert.equal((await probeDesktop({ ...bridge, convertInfo: async () => ({ available: false, pdfa: false, downloadUrl: 'https://lo' }) })).state, 'missing');
  const old = desktopBackend(bridge, { available: true, version: '7.3.7.2', pdfa: false });
  assert.ok(!old.supports('pdfa'), 'LibreOffice < 7.4 can’t pick a PDF/A level');
  await assert.rejects(desktopBackend({ ...bridge, convert: async () => { throw new Error('conversion timed out after 120s'); } }, { available: true, pdfa: true }).fromPdf(PDF, 'docx'),
    (e: ConvertError) => e.code === 'timeout');
});

test('veraPDF report: failing PDF/A-2b grouped by clause with plain explanations', () => {
  const r = normalizeVeraPdf(fixture('verapdf-2b-fail.json'));
  assert.equal(r.compliant, false);
  assert.equal(r.standard, 'PDF/A');
  assert.equal(r.failedRules, 4);
  assert.equal(r.failedChecks, 36);
  assert.deepEqual(r.groups.map((g) => g.clause), ['6.1.3', '6.2.4.3', '6.2.11.4.1', '6.6.2.1'], 'sorted numerically, not as strings');
  const fonts = r.groups.find((g) => g.clause === '6.2.11.4.1')!;
  assert.equal(fonts.title, 'Fonts must be embedded');
  assert.match(fonts.explanation, /inside the file/);
  assert.ok(fonts.fix);
  assert.deepEqual(fonts.rules[0].pages, [1]);
  assert.match(fonts.rules[0].locations[0], /^Page 1 · font Helvetica-Bold$/);
  assert.equal(r.groups.find((g) => g.clause === '6.6.2.1')!.title, 'Document metadata (XMP)');
});

test('veraPDF report: PDF/UA uses accessibility explanations; pass; parse error', () => {
  const ua = normalizeVeraPdf(fixture('verapdf-ua1-fail.json'));
  assert.equal(ua.standard, 'PDF/UA');
  assert.equal(ua.compliant, false);
  const tagged = ua.groups.find((g) => g.clause === '7.1')!;
  assert.equal(tagged.title, 'Tagging and reading structure');
  assert.ok(ua.groups.every((g) => g.title && !/^Clause/.test(g.title) || g.clause.startsWith('6')), 'known clauses get plain titles');
  const pass = normalizeVeraPdf(fixture('verapdf-2b-pass.json'));
  assert.equal(pass.compliant, true);
  assert.equal(pass.groups.length, 0);
  assert.ok(pass.passedRules > 100);
  const bad = normalizeVeraPdf(fixture('verapdf-parse-error.json'));
  assert.equal(bad.compliant, false);
  assert.match(bad.error ?? '', /damaged|valid PDF/);
  assert.equal(normalizeVeraPdf(null).error !== undefined, true, 'garbage → error, never a throw');
  assert.ok(compareClauses('6.2.11', '6.2.4') > 0);
  assert.equal(describeLocation('root'), 'Whole document');
});

test('layoutGrid rebuilds rows and columns from positioned text', () => {
  // Header + two data rows; columns at x = 50, 200, 320. y is PDF-up.
  const box = (text: string, left: number, top: number) => ({ text, left, right: left + text.length * 5, top, bottom: top - 10 });
  const grid = layoutGrid([
    box('Item', 50, 700), box('Qty', 200, 700), box('Price', 320, 700),
    box('Apples', 50, 680), box('3', 202, 680), box('1,250.50', 320, 681),
    box('Pears', 50, 660), box('007', 200, 660), box('n/a', 321, 659),
    box('Total', 50, 600), box('due', 80, 600),
  ]);
  assert.deepEqual(grid, [
    ['Item', 'Qty', 'Price'],
    ['Apples', 3, 1250.5],
    ['Pears', '007', 'n/a'],
    ['Total due'],
  ]);
  assert.deepEqual(layoutGrid([]), []);
  assert.equal(toCellValue('12%'), '12%');
  assert.equal(toCellValue('-4.5'), -4.5);
  assert.equal(columnName(0), 'A');
  assert.equal(columnName(27), 'AB');
});

test('buildXlsx writes a workbook Excel/openpyxl can read (one sheet per page)', () => {
  const bytes = buildXlsx([
    { name: 'Page 1', rows: [['Item', 'Qty'], ['Apples <& "co">', 3]] },
    { name: 'Page 1', rows: [] },
    { name: 'Bad/Name:*?', rows: [['x']] },
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'cpdf-xlsx-'));
  const p = join(dir, 'out.xlsx');
  writeFileSync(p, bytes);
  const out = JSON.parse(execFileSync('python3', ['-c', `
import openpyxl, json, sys
wb = openpyxl.load_workbook(sys.argv[1])
print(json.dumps({'names': wb.sheetnames, 'a': [[c.value for c in r] for r in wb.worksheets[0].iter_rows()]}))`, p]).toString());
  assert.deepEqual(out.names, ['Page 1', 'Page 1 (2)', 'Bad Name']);
  assert.deepEqual(out.a, [['Item', 'Qty'], ['Apples <& "co">', 3]]);
});

test('formats', () => {
  assert.equal(familyOf('deck.PPTX'), 'powerpoint');
  assert.equal(familyOf('notes.md'), 'markdown');
  assert.equal(familyOf('x.exe'), null);
  assert.match(TO_PDF_ACCEPT, /\.docx/);
});
