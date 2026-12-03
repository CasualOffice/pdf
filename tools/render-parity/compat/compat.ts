// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Compatibility harness: open every corpus file with the SAME engines the editor
// ships (PDFium-WASM, pdf-lib, the Rust core wasm) and run a round trip through
// every write path, then validate each output independently (PyMuPDF + qpdf via
// pikepdf + pdf-lib re-open + PDFium re-open + our PKCS#7 verifier).
//
//   node --experimental-transform-types --no-warnings \
//     --import ./tools/render-parity/compat/register.mjs \
//     tools/render-parity/compat/compat.ts <corpusDir> [--fast] [--doc docs/COMPATIBILITY.md] [--json out.json]
//
// Exit code 1 when any cell is FAIL (an unexpected break). Known, documented
// limitations are LIMIT cells and don't fail the run.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { PNG } from 'pngjs';

const here = dirname(fileURLToPath(import.meta.url));
const SDK = join(here, '../../../packages/pdf-sdk/src');
const te = await import(join(SDK, 'textedit-pdfium.ts'));
const sec = await import(join(SDK, 'tools/security.ts'));
const rcore = await import(join(SDK, 'redact-core.ts'));
const redact = await import(join(SDK, 'redact.ts'));
const merge = await import(join(SDK, 'merge.ts'));
const compress = await import(join(SDK, 'tools/compress.ts'));
const pixels = await import(join(SDK, 'tools/compress-pixels.ts'));
const ocr = await import(join(SDK, 'ocr/index.ts'));
const furniture = await import(join(SDK, 'page-furniture.ts'));
const flatten = await import(join(SDK, 'tools/flatten.ts'));
const sign = await import(join(SDK, 'sign.ts'));
const verify = await import(join(SDK, 'verify.ts'));

const args = process.argv.slice(2);
const corpus = args.find((a) => !a.startsWith('--')) ?? join(here, 'corpus');
const fast = args.includes('--fast');
const docOut = args.includes('--doc') ? args[args.indexOf('--doc') + 1] : null;
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;

interface Entry {
  file: string; group: string; feature: string; pages: number; text: string | null; password: string | null;
  encrypted: boolean; signed: boolean; certified?: boolean; expect: 'open' | 'password' | 'degrade' | 'unreadable'; embeddedFont?: string;
}
const manifest: Entry[] = JSON.parse(readFileSync(join(corpus, 'manifest.json'), 'utf8'));
// Fast (per-PR) subset: one representative per feature family.
const FAST = new Set([
  'v13-classic.pdf', 'objstm-xrefstream.pdf', 'incremental.pdf', 'linearized.pdf', 'broken-xref-offsets.pdf',
  'enc-aes-256.pdf', 'enc-rc4-40.pdf', 'enc-owner-only-aes256.pdf', 'font-cff.pdf', 'font-cid-cjk-vertical.pdf', 'font-type3.pdf',
  'font-truetype-embedded.pdf', 'form-acroform.pdf', 'form-xfa-only.pdf', 'annots-all-types-raw.pdf', 'images-codecs.pdf',
  'pages-rotate-boxes.pdf', 'signed-approval.pdf', 'signed-xrefstream.pdf', 'actions-javascript.pdf',
]);
const entries = manifest.filter((e) => (!fast || FAST.has(e.file)) && (!only || only.includes(e.file)));

type Status = 'PASS' | 'FAIL' | 'LIMIT' | 'N/A';
interface Cell { status: Status; note?: string; ms?: number }
const OPS = ['open', 'annotate', 'textedit', 'redact-text', 'redact-flatten', 'organize', 'merge', 'compress', 'ocr-layer', 'page-numbers', 'flatten', 'protect-unlock', 'sign'] as const;
type Op = (typeof OPS)[number];
const results: { entry: Entry; cells: Partial<Record<Op, Cell>> }[] = [];

const tmp = mkdtempSync(join(tmpdir(), 'cpdf-compat-'));
let seq = 0;
const sample = new Uint8Array(readFileSync(join(here, '../fixtures/sample.pdf')));

// ── engine helpers ──────────────────────────────────────────────────────────

function validate(bytes: Uint8Array, password = ''): Record<string, any> {
  const f = join(tmp, `o${seq++}.pdf`);
  writeFileSync(f, bytes);
  const out = execFileSync('python3', [join(here, 'validate.py'), password ? `${f}::${password}` : f], { maxBuffer: 64 << 20 }).toString();
  return JSON.parse(out.trim().split('\n').pop()!);
}

const notBlank = (r: { data: Uint8ClampedArray }) => {
  for (let i = 0; i < r.data.length; i += 4 * 7) if (r.data[i] < 235 || r.data[i + 1] < 235 || r.data[i + 2] < 235) return true;
  return false;
};

async function pdfiumOpen(bytes: Uint8Array, password = '') {
  const d = await te.openPdfiumDocument(bytes, password);
  try {
    const text = Array.from({ length: Math.min(d.pageCount, 12) }, (_, i) => d.pageText(i)).join('\n');
    let rendered = false;
    for (let i = 0; i < Math.min(d.pageCount, 3) && !rendered; i++) {
      try { rendered = notBlank(d.renderPage(i, 160)); } catch { /* degenerate page box: try the next page */ }
    }
    return { pages: d.pageCount, text, page0: d.pageCount ? d.pageText(0) : '', rendered };
  } finally {
    d.close();
  }
}

/** The editor's annotate-then-Download path: a PDFium annotation + EmbedPDF's
 *  PDFiumExt_SaveAsCopy export. */
async function pdfiumAnnotate(bytes: Uint8Array): Promise<Uint8Array> {
  const p: any = await te.ensurePdfium();
  const m = p.pdfium;
  const ptr = m._malloc(bytes.length);
  m.HEAPU8.set(bytes, ptr);
  const doc = p.FPDF_LoadMemDocument(ptr, bytes.length, '');
  if (!doc) { m._free(ptr); throw new Error('PDFium could not open'); }
  try {
    const page = p.FPDF_LoadPage(doc, 0);
    const annot = p.FPDFPage_CreateAnnot(page, 5 /* SQUARE */);
    const rect = m._malloc(16);
    new Float32Array(m.HEAPU8.buffer, rect, 4).set([20, 120, 120, 20]);
    p.FPDFAnnot_SetRect(annot, rect);
    m._free(rect);
    p.FPDFAnnot_SetColor(annot, 0, 255, 0, 0, 255);
    const s = 'compat note';
    const w = m._malloc((s.length + 1) * 2);
    m.stringToUTF16(s, w, (s.length + 1) * 2);
    p.FPDFAnnot_SetStringValue(annot, 'Contents', w);
    m._free(w);
    p.FPDFPage_CloseAnnot(annot);
    p.FPDF_ClosePage(page);
    return saveCopy(p, doc);
  } finally {
    p.FPDF_CloseDocument(doc);
    m._free(ptr);
  }
}

function saveCopy(p: any, doc: number): Uint8Array {
  const writer = p.PDFiumExt_OpenFileWriter();
  try {
    p.PDFiumExt_SaveAsCopy(doc, writer);
    const size = p.PDFiumExt_GetFileWriterSize(writer);
    const buf = p.pdfium._malloc(size);
    p.PDFiumExt_GetFileWriterData(writer, buf, size);
    const out = p.pdfium.HEAPU8.slice(buf, buf + size);
    p.pdfium._free(buf);
    return out;
  } finally {
    p.PDFiumExt_CloseFileWriter(writer);
  }
}

/** The editor's Organize path: EmbedPDF mergePages (FPDF_ImportPages into a new
 *  document, reversed order) + pdf-lib rotation of the first page. */
async function pdfiumOrganize(bytes: Uint8Array, n: number): Promise<Uint8Array> {
  const p: any = await te.ensurePdfium();
  const m = p.pdfium;
  const ptr = m._malloc(bytes.length);
  m.HEAPU8.set(bytes, ptr);
  const src = p.FPDF_LoadMemDocument(ptr, bytes.length, '');
  const dst = p.FPDF_CreateNewDocument();
  try {
    const order = Array.from({ length: n }, (_, i) => n - i).join(',');
    if (!p.FPDF_ImportPages(dst, src, order, 0)) throw new Error('FPDF_ImportPages failed');
    let out = saveCopy(p, dst);
    const { degrees } = await import('pdf-lib');
    const pdf = await PDFDocument.load(out);
    const pg = pdf.getPage(0);
    pg.setRotation(degrees((pg.getRotation().angle + 90) % 360));
    out = await pdf.save();
    return out;
  } finally {
    p.FPDF_CloseDocument(dst);
    p.FPDF_CloseDocument(src);
    m._free(ptr);
  }
}

async function pdfiumExport(bytes: Uint8Array): Promise<Uint8Array> {
  const p: any = await te.ensurePdfium();
  const m = p.pdfium;
  const ptr = m._malloc(bytes.length);
  m.HEAPU8.set(bytes, ptr);
  const doc = p.FPDF_LoadMemDocument(ptr, bytes.length, '');
  if (!doc) { m._free(ptr); throw new Error('PDFium could not open'); }
  try { return saveCopy(p, doc); } finally { p.FPDF_CloseDocument(doc); m._free(ptr); }
}

/** First editable text run on page 0 that carries the corpus marker text. */
async function markerRun(bytes: Uint8Array) {
  const runs = await te.listTextRuns(bytes, 0);
  return runs.find((r: any) => /Compat/.test(r.text) && r.editable) ?? runs.find((r: any) => r.editable) ?? null;
}

async function pageBox(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const mb = pdf.getPage(0).getMediaBox();
  return mb;
}

const rx = (s: string) => s.replace(/\s+/g, ' ');
const has = (hay: string | undefined | null, needle: string | null) => !needle || rx(hay ?? '').includes(rx(needle));

// ── run ─────────────────────────────────────────────────────────────────────

async function time<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now();
  const r = await fn();
  return [r, Math.round(performance.now() - t)];
}

async function cell(fn: () => Promise<Cell>): Promise<Cell> {
  const t = performance.now();
  try {
    const c = await fn();
    return { ...c, ms: Math.round(performance.now() - t) };
  } catch (e) {
    return { status: 'FAIL', note: `threw: ${(e as Error).message?.slice(0, 160)}`, ms: Math.round(performance.now() - t) };
  }
}

/** Generic output check: re-opens with PDFium, pdf-lib, PyMuPDF and qpdf. */
async function checkOutput(out: Uint8Array, want: { pages: number; text?: string | null; noText?: string | null; noTextPage0?: string | null; font?: string; sigsValid?: number; password?: string }): Promise<Cell> {
  const problems: string[] = [];
  const pw = want.password ?? '';
  let pd;
  try { pd = await pdfiumOpen(out, pw); } catch (e) { return { status: 'FAIL', note: `PDFium re-open: ${(e as Error).message}` }; }
  if (pd.pages !== want.pages) problems.push(`PDFium pages ${pd.pages}≠${want.pages}`);
  if (!pd.rendered) problems.push('renders blank');
  if (!pw) {
    try { const d = await PDFDocument.load(out); if (d.getPageCount() !== want.pages) problems.push(`pdf-lib pages ${d.getPageCount()}`); } catch (e) { problems.push(`pdf-lib: ${(e as Error).message.slice(0, 60)}`); }
  }
  const v = validate(out, pw);
  if (!v.mupdfOk) problems.push(`MuPDF: ${v.mupdfError}`);
  else if (v.pages !== want.pages) problems.push(`MuPDF pages ${v.pages}`);
  if (!v.qpdfOk) problems.push(`qpdf: ${v.qpdfProblems?.[0]}`);
  if (want.text && !(has(pd.text, want.text) || has(v.text, want.text))) problems.push(`text "${want.text}" lost`);
  if (want.noText && (has(pd.text, want.noText) || has(v.text, want.noText))) problems.push(`text "${want.noText}" still present`);
  if (want.noTextPage0 && has(pd.page0, want.noTextPage0)) problems.push(`page-1 text "${want.noTextPage0}" still present`);
  if (want.font && v.fonts && !Object.entries(v.fonts).some(([k, e]) => k.includes(want.font!) && e)) problems.push(`font ${want.font} no longer embedded`);
  if (want.sigsValid != null) {
    const sigs = await verify.verifyPdfSignatures(out);
    const ok = sigs.filter((s: any) => s.digestValid && s.signatureValid).length;
    if (ok < want.sigsValid) problems.push(`${ok}/${want.sigsValid} signatures valid`);
  }
  return problems.length ? { status: 'FAIL', note: problems.join('; ') } : { status: 'PASS' };
}

for (const e of entries) {
  const raw = new Uint8Array(readFileSync(join(corpus, e.file)));
  const cells: Partial<Record<Op, Cell>> = {};
  results.push({ entry: e, cells });
  process.stdout.write(`${e.file.padEnd(34)} `);

  // OPEN — PDFium (the viewer), with the password when the file needs one.
  cells.open = await cell(async () => {
    if (e.expect === 'password') {
      try { await pdfiumOpen(raw); return { status: 'FAIL', note: 'opened without its password' }; } catch (err) {
        if (!(err instanceof te.PdfPasswordError)) return { status: 'FAIL', note: `wrong error: ${(err as Error).message}` };
      }
    }
    if (e.expect === 'unreadable') {
      try { await pdfiumOpen(raw); return { status: 'FAIL', note: 'expected unreadable, but opened' }; } catch {
        return { status: 'LIMIT', note: 'PDFium cannot repair it — the editor shows “This file isn’t a readable PDF” + Open another file' };
      }
    }
    const o = await pdfiumOpen(raw, e.password ?? '');
    const probs: string[] = [];
    if (o.pages !== e.pages) probs.push(`pages ${o.pages}≠${e.pages}`);
    if (!o.rendered) probs.push('renders blank');
    if (e.text && !has(o.text, e.text)) probs.push(`text "${e.text}" not extracted`);
    if (probs.length) return { status: 'FAIL', note: probs.join('; ') };
    return { status: e.expect === 'degrade' ? 'LIMIT' : 'PASS', note: e.expect === 'degrade' ? 'XFA not rendered — shows the static fallback page' : undefined };
  });
  if (cells.open.status === 'FAIL' || e.expect === 'unreadable') { console.log(`open ${cells.open.status}`, cells.open.note); continue; }

  // Encrypted inputs go through Unlock first (the same Rust core as the tool),
  // then every other write path works on the decrypted bytes.
  let bytes = raw;
  if (e.encrypted) {
    try { bytes = await sec.unlockPdf(raw, e.password ?? ''); } catch (err) {
      cells['protect-unlock'] = { status: 'FAIL', note: `unlock: ${(err as Error).message}` };
      console.log('unlock FAIL');
      continue;
    }
  }
  // Like the editor: every write path works on the viewer's export (PDFium
  // SaveAsCopy — which also repairs damaged files), except signing, which signs
  // the untouched original so existing signatures survive (incremental).
  const original = bytes;
  bytes = await pdfiumExport(bytes);
  const base = await pdfiumOpen(bytes);
  const text = e.text;
  const keep = { pages: e.pages, text, font: e.embeddedFont };
  const priorSigs = e.signed ? (await verify.verifyPdfSignatures(original)).length : 0;

  cells.annotate = await cell(async () => {
    const out = await pdfiumAnnotate(e.signed && !e.encrypted ? original : bytes);
    const c = await checkOutput(out, keep);
    if (c.status === 'PASS' && e.signed) {
      const sigs = await verify.verifyPdfSignatures(out);
      const intact = sigs.filter((s: any) => s.digestValid && s.signatureValid).length;
      if (intact < priorSigs) return { status: 'LIMIT', note: 'export rewrites the file → prior signature no longer verifies (app warns + drops to View on signed docs)' };
    }
    return c;
  });

  cells.textedit = await cell(async () => {
    const run = await markerRun(bytes);
    if (!run) return { status: 'N/A', note: 'no editable text run on page 1' };
    const next = run.text.includes('Compat') ? run.text.replace('Compat', 'Edited') : `${run.text}x`;
    const r = await te.editTextRun(bytes, 0, run.index, run.indices, next);
    const c = await checkOutput(r.bytes, { pages: e.pages, text: next.includes('Edited') ? 'Edited' : null });
    if (c.status === 'PASS' && r.substituted) c.note = 'font substituted (subset/new glyphs — disclosed in UI)';
    return c;
  });

  // Surgical (char-level) redaction of the marker line; other text must survive.
  let markerText = '';
  let mark: { pageIndex: number; x: number; y: number; w: number; h: number } | null = null;
  try {
    const run = await markerRun(bytes);
    if (run) {
      const mb = await pageBox(bytes);
      markerText = run.text.trim();
      mark = { pageIndex: 0, x: (run.left - mb.x) / mb.width, y: (mb.y + mb.height - run.top) / mb.height, w: (run.right - run.left) / mb.width, h: (run.top - run.bottom) / mb.height };
    }
  } catch { /* N/A below */ }
  const others = base.text.includes('quick brown') && !markerText.includes('quick brown') && e.pages >= 1 ? 'quick brown' : null;

  cells['redact-text'] = await cell(async () => {
    if (!mark) return { status: 'N/A', note: 'no text run to mark' };
    let r;
    try { r = await rcore.redactSurgical(bytes, [mark]); } catch (err) {
      const out = await flattenPage(bytes, 0, mark);
      const c = await checkOutput(out, { pages: e.pages, noTextPage0: markerText });
      return c.status === 'PASS' ? { status: 'LIMIT', note: `surgical core refused (${String(err).slice(0, 60)}) → whole-page flatten fallback, text removed` } : c;
    }
    let out = r.bytes;
    let note: string | undefined;
    if (r.lowConfidencePages.includes(0)) {
      note = 'core reported low confidence → page flattened (fail-closed)';
      out = await flattenPage(out, 0, mark);
    }
    const c = await checkOutput(out, { pages: e.pages, noTextPage0: markerText, text: note ? null : others });
    return note && c.status === 'PASS' ? { ...c, note } : c;
  });

  cells['redact-flatten'] = await cell(async () => {
    if (!mark) return { status: 'N/A', note: 'no text run to mark' };
    const out = await flattenPage(bytes, 0, mark);
    return checkOutput(out, { pages: e.pages, noTextPage0: markerText });
  });

  cells.organize = await cell(async () => checkOutput(await pdfiumOrganize(bytes, e.pages), keep));
  cells.merge = await cell(async () => checkOutput(await merge.mergePdfs(bytes, sample), { ...keep, pages: e.pages + 1 }));
  cells.compress = await cell(async () => {
    try {
      const r = await compress.compressPdf(bytes, { level: 'recommended', codec: pixels.jsCodec });
      return checkOutput(r.bytes, keep);
    } catch (err) {
      if (err instanceof compress.CompressError && e.signed) return { status: 'LIMIT', note: 'refuses signed PDFs (would invalidate the signature) — by design' };
      throw err;
    }
  });
  cells['ocr-layer'] = await cell(async () => {
    const out = await ocr.addTextLayer(bytes, [{ pageIndex: 0, width: 1000, height: 1000, lines: [{ text: 'OCRLAYER', score: 1, x: 50, y: 900, w: 300, h: 40 }] }]);
    return checkOutput(out, { ...keep, text: 'OCRLAYER' });
  });
  cells['page-numbers'] = await cell(async () => {
    const r = await furniture.addPageNumbers(bytes, { format: 'Pg {n} of {p}' });
    return checkOutput(r.bytes, { ...keep, text: `Pg 1 of ${e.pages}` });
  });
  cells.flatten = await cell(async () => {
    const r = await flatten.flattenPdf(bytes, { forms: true, annotations: true });
    return checkOutput(r.bytes, keep);
  });
  cells['protect-unlock'] = await cell(async () => {
    const locked = await sec.protectPdf(bytes, { openPassword: 'compat-pw' });
    try { await te.openPdfiumDocument(locked); return { status: 'FAIL', note: 'protected file opened without a password' }; } catch (err) {
      if (!(err instanceof te.PdfPasswordError)) return { status: 'FAIL', note: `protected file: ${(err as Error).message}` };
    }
    const c1 = await checkOutput(locked, { ...keep, password: 'compat-pw' });
    if (c1.status !== 'PASS') return { ...c1, note: `protected: ${c1.note}` };
    const plain = await sec.unlockPdf(locked, 'compat-pw');
    const c2 = await checkOutput(plain, keep);
    return c2.status !== 'PASS' ? { ...c2, note: `unlocked: ${c2.note}` } : { status: 'PASS', note: e.encrypted ? 'decrypted input, then re-protected (AES-256)' : undefined };
  });
  cells.sign = await cell(async () => {
    let out;
    try { out = await sign.signPdf({ pdf: e.encrypted ? bytes : original, signerName: 'Compat Signer' }); } catch (err) {
      if (e.signed && /already signed/.test((err as Error).message)) return { status: 'LIMIT', note: 'already-signed file with an xref stream: refuses to countersign rather than break the first signature' };
      throw err;
    }
    const c = await checkOutput(out, { ...keep, sigsValid: priorSigs + 1 });
    if (c.status === 'PASS' && priorSigs) c.note = `incremental — ${priorSigs} prior signature(s) still valid`;
    return c;
  });

  console.log(OPS.map((o) => (cells[o]?.status ?? '-')[0]).join(''));
}

async function flattenPage(bytes: Uint8Array, pageIndex: number, m: { x: number; y: number; w: number; h: number }): Promise<Uint8Array> {
  const d = await te.openPdfiumDocument(bytes);
  try {
    const r = d.renderPage(pageIndex, 900);
    const png = new PNG({ width: r.width, height: r.height });
    png.data = Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    const x0 = Math.floor(m.x * r.width), y0 = Math.floor(m.y * r.height);
    const x1 = Math.ceil((m.x + m.w) * r.width), y1 = Math.ceil((m.y + m.h) * r.height);
    for (let y = Math.max(0, y0); y < Math.min(r.height, y1); y++) for (let x = Math.max(0, x0); x < Math.min(r.width, x1); x++) {
      const i = (y * r.width + x) * 4;
      png.data[i] = png.data[i + 1] = png.data[i + 2] = 0; png.data[i + 3] = 255;
    }
    return redact.buildRedactedPdf(bytes, [{ pageIndex, png: new Uint8Array(PNG.sync.write(png)) }]);
  } finally {
    d.close();
  }
}

// ── report ──────────────────────────────────────────────────────────────────

const counts = { PASS: 0, FAIL: 0, LIMIT: 0, 'N/A': 0 } as Record<Status, number>;
for (const r of results) for (const o of OPS) { const c = r.cells[o]; if (c) counts[c.status]++; }
console.log(`\n${results.length} files · PASS ${counts.PASS} · LIMIT ${counts.LIMIT} · N/A ${counts['N/A']} · FAIL ${counts.FAIL}`);
for (const r of results) for (const o of OPS) { const c = r.cells[o]; if (c?.status === 'FAIL') console.log(`FAIL ${r.entry.file} ${o}: ${c.note}`); }

if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 1));
if (docOut) {
  const sym: Record<Status, string> = { PASS: '✅', FAIL: '❌', LIMIT: '⚠️', 'N/A': '—' };
  const head = ['File', 'Feature', ...OPS];
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  const notes: string[] = [];
  for (const r of results) {
    lines.push(`| \`${r.entry.file}\` | ${r.entry.feature.replace(/\|/g, '/')} | ${OPS.map((o) => {
      const c = r.cells[o];
      if (!c) return '·';
      if (c.note && c.status !== 'PASS') notes.push(`- \`${r.entry.file}\` · **${o}** — ${c.note}`);
      return sym[c.status];
    }).join(' | ')} |`);
  }
  const doc = readFileSync(docOut, 'utf8');
  const block = [
    '<!-- compat-matrix:start -->',
    `_Generated by \`tools/render-parity/compat/compat.ts\` over ${results.length} corpus files — ✅ ${counts.PASS} · ⚠️ ${counts.LIMIT} · — ${counts['N/A']} · ❌ ${counts.FAIL}._`,
    '',
    ...lines,
    '',
    notes.length ? '**Cell notes** (⚠️ known limitation · ❌ failure · — not applicable):' : '',
    '',
    ...notes,
    '<!-- compat-matrix:end -->',
  ].join('\n');
  writeFileSync(docOut, doc.replace(/<!-- compat-matrix:start -->[\s\S]*<!-- compat-matrix:end -->/, block));
}
process.exit(counts.FAIL ? 1 : 0);
