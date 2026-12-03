// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Signing real-world PDFs (audit FUN-22 / FUN-23). Fixtures from
// make-sigsec-fixtures.py: LibreOffice (+ PDF/A), ReportLab, a ReportLab AcroForm,
// a pyHanko-signed file (classic xref) and a pyHanko-signed file over an xref
// STREAM. Each one is signed with our writer, then checked by OTHER readers
// (validate-signed.py: qpdf, pyHanko, PyMuPDF, pdfsig) and by our verifier:
//
//   • the file parses cleanly (no qpdf warnings, pdf-lib strict parse);
//   • the new signature is reachable from /AcroForm and valid (pyHanko, ours);
//   • every field that was there before is still there (forms keep working);
//   • every earlier signature still validates (countersigning is incremental);
//   • the original bytes are an exact prefix of the output (UX-F2).
//
// And the fail-closed gate: a writer that produces a broken file must throw, not
// hand back bytes (simulated by corrupting the output inside the post-check).
//
//   node --experimental-transform-types --test tools/render-parity/verify-signing-realworld.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildSelfSignedP12, signPdfWithP12, checkSignedOutput, SignatureCheckError } from '../../packages/pdf-sdk/src/sign.ts';
import { verifyPdfSignatures } from '../../packages/pdf-sdk/src/verify.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fx = (n: string) => new Uint8Array(readFileSync(resolve(here, 'fixtures', n)));
const tmp = mkdtempSync(join(tmpdir(), 'sign-rw-'));

interface Validation { tools: string[]; skipped: string[]; errors: string[]; signatures: number | null; fields: number | null; fieldNames: string[] }
function validate(bytes: Uint8Array, name: string): Validation | null {
  const p = join(tmp, name);
  writeFileSync(p, bytes);
  try {
    return JSON.parse(execFileSync('python3', [resolve(here, 'validate-signed.py'), p], { encoding: 'utf8' }));
  } catch {
    return null; // no python — the JS checks below still run
  }
}

let p12: Uint8Array;
test.before(async () => {
  const b64 = await buildSelfSignedP12('Real World Signer');
  p12 = Uint8Array.from(Buffer.from(b64, 'base64'));
});

const CASES = [
  { file: 'sign-lo.pdf', priorSigs: 0, fields: 0 },
  { file: 'sign-lo-pdfa.pdf', priorSigs: 0, fields: 0 },
  { file: 'sign-rl.pdf', priorSigs: 0, fields: 0 },
  { file: 'sign-form.pdf', priorSigs: 0, fields: 5 },
  { file: 'sign-signed.pdf', priorSigs: 1, fields: 1 },
  { file: 'sign-signed-xstm.pdf', priorSigs: 1, fields: 6 },
  { file: 'sample.pdf', priorSigs: 0, fields: 0 },
];

for (const c of CASES) {
  test(`sign ${c.file}: well-formed incremental update, all signatures valid`, async () => {
    const src = fx(c.file);
    const before = await verifyPdfSignatures(src);
    assert.equal(before.length, c.priorSigs, 'fixture signature count');
    const out = await signPdfWithP12(src, p12, 'casual-pdf', { signerName: 'Real World Signer' });

    // Original bytes are preserved verbatim (incremental update).
    assert.ok(out.length > src.length);
    assert.equal(Buffer.compare(Buffer.from(out.subarray(0, src.length)), Buffer.from(src)), 0, 'original bytes kept as prefix');

    const sigs = await verifyPdfSignatures(out);
    assert.equal(sigs.length, c.priorSigs + 1, 'signature count after signing');
    for (const s of sigs) assert.ok(s.valid, `signature ${s.index} (${s.signerName}) valid`);
    const mine = sigs.filter((s) => s.coversWholeDocument);
    assert.equal(mine.length, 1, 'exactly one signature covers the whole file');
    assert.equal(mine[0].signerName, 'Real World Signer');

    const v = validate(out, c.file.replace('.pdf', '.signed.pdf'));
    if (v) {
      assert.deepEqual(v.errors, [], `external validators: ${v.errors.join(' | ')}`);
      if (v.signatures != null) assert.equal(v.signatures, c.priorSigs + 1, 'external readers see every signature');
      if (v.fields != null) assert.equal(v.fields, c.fields + 1, `fields kept (+1 signature): ${v.fieldNames.join(',')}`);
    }
  });
}

test('signing twice (countersign our own signature) keeps both valid', async () => {
  const once = await signPdfWithP12(fx('sign-lo.pdf'), p12, 'casual-pdf', { signerName: 'First' });
  const twice = await signPdfWithP12(once, p12, 'casual-pdf', { signerName: 'Second' });
  const sigs = await verifyPdfSignatures(twice);
  assert.equal(sigs.length, 2);
  assert.ok(sigs.every((s) => s.valid));
  const v = validate(twice, 'lo-twice.pdf');
  if (v) {
    assert.deepEqual(v.errors, []);
    if (v.signatures != null) assert.equal(v.signatures, 2);
  }
});

test('a large file (~1 MB) signs and verifies (no call-stack overflow in the verifier)', async () => {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const noise = new Uint8Array(1_000_000);
  for (let i = 0; i < noise.length; i += 65536) crypto.getRandomValues(noise.subarray(i, Math.min(noise.length, i + 65536)));
  doc.addPage().drawText('big');
  doc.context.register(doc.context.flateStream(noise));
  const big = await doc.save({ useObjectStreams: false });
  const out = await signPdfWithP12(big, p12, 'casual-pdf', { signerName: 'Big' });
  const [s] = await verifyPdfSignatures(out);
  assert.ok(s.valid && s.coversWholeDocument);
});

test('post-check fails closed on a broken output (no bytes handed back)', async () => {
  const src = fx('sign-form.pdf');
  const good = await signPdfWithP12(src, p12, 'casual-pdf', { signerName: 'X' });
  const prior = await verifyPdfSignatures(src);
  // Accepts the good one.
  await checkSignedOutput(src, good, prior);
  // A dictionary spliced shut early (the FUN-22 shape) → refused.
  const s = Buffer.from(good).toString('latin1');
  const at = s.lastIndexOf('/SigFlags');
  const broken = Buffer.from(s.slice(0, at) + '>>\n' + s.slice(at), 'latin1');
  await assert.rejects(checkSignedOutput(src, new Uint8Array(broken), prior), SignatureCheckError);
  // Fields dropped (the FUN-23 shape) → refused.
  const dropped = Buffer.from(s.replace(/\/Fields\s*\[([^\]]*)\]\s*(?=[^]*startxref\s*\d+\s*%%EOF\s*$)/, (m, inner) => m.replace(inner, inner.replace(/^\s*\d+ 0 R/, ' '))), 'latin1');
  if (!dropped.equals(Buffer.from(good))) await assert.rejects(checkSignedOutput(src, new Uint8Array(dropped), prior), SignatureCheckError);
  // Earlier signature's bytes changed → refused.
  const signed = fx('sign-signed.pdf');
  const counter = await signPdfWithP12(signed, p12, 'casual-pdf', { signerName: 'Y' });
  const tampered = new Uint8Array(counter);
  tampered[Buffer.from(tampered).indexOf('ReportLab', 200)] ^= 1; // inside both signed ranges
  await assert.rejects(checkSignedOutput(signed, tampered, await verifyPdfSignatures(signed)), SignatureCheckError);
});

test('an encrypted PDF is refused with a plain message (never half-signed)', async () => {
  await assert.rejects(
    signPdfWithP12(fx('enc-aes256.pdf'), p12, 'casual-pdf', { signerName: 'Z' }),
    /password-protected/i,
  );
});
