// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Negative fixtures for the signature verifier's TRUST claims (audit SEC-2/3/4,
// BUG-16). The tamper test covers "changed bytes → invalid"; these cover the
// attacks that changed nothing inside the signed range and still used to read
// as a green "Signature valid":
//
//   SEC-2  a forged identity ("Bank of America", "issued by DigiCert") is NOT
//          reported as verified — with no trusted root the verdict is
//          "intact, identity NOT verified"; a real chain to a configured anchor is.
//   SEC-3  a `/ByteRange` that is not part of a real signature dictionary (a
//          comment, a stream) is not a signature at all.
//   SEC-4  bytes appended after the signed range → "changed after signing";
//          a fake ByteRange planted in front of the file (wrapping) → invalid.
//   BUG-16 the signer name is the identity passed in / the certificate CN.
//
//   node --experimental-transform-types --test tools/render-parity/verify-signature-trust.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildSelfSignedP12, signPdfWithP12 } from '../../packages/pdf-sdk/src/sign.ts';
import { verifyPdfSignatures } from '../../packages/pdf-sdk/src/verify.ts';

const here = dirname(fileURLToPath(import.meta.url));
// node-forge is the SDK's dependency (not the harness's) — resolve it from there.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const forge: any = createRequire(resolve(here, '../../packages/pdf-sdk/package.json'))('node-forge');
const sample = () => new Uint8Array(readFileSync(resolve(here, 'fixtures/sample.pdf')));
const PASS = 'pw';

type Name = { name: string; value: string }[];
function makeCert(opts: {
  subject: Name;
  issuer: Name;
  publicKey: any;
  signingKey: any;
  ca?: boolean;
  serial: string;
  keyUsage?: Record<string, boolean>;
  notBefore?: Date;
  notAfter?: Date;
}) {
  const c = forge.pki.createCertificate();
  c.publicKey = opts.publicKey;
  c.serialNumber = opts.serial;
  c.validity.notBefore = opts.notBefore ?? new Date(Date.now() - 864e5);
  c.validity.notAfter = opts.notAfter ?? new Date(Date.now() + 864e8);
  c.setSubject(opts.subject);
  c.setIssuer(opts.issuer);
  const ext: unknown[] = [{ name: 'basicConstraints', cA: !!opts.ca }];
  if (opts.keyUsage) ext.push({ name: 'keyUsage', ...opts.keyUsage });
  else if (opts.ca) ext.push({ name: 'keyUsage', keyCertSign: true, cRLSign: true });
  c.setExtensions(ext as never);
  c.sign(opts.signingKey, forge.md.sha256.create());
  return c;
}
function p12Of(key: any, chain: any[]): Uint8Array {
  const der = forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(key, chain, PASS, { algorithm: '3des' })).getBytes();
  return Uint8Array.from(der, (ch) => ch.charCodeAt(0));
}
const kp = () => forge.pki.rsa.generateKeyPair(1024);

test('SEC-2: a forged "DigiCert"-issued identity is NOT verified', async () => {
  const k = kp();
  const cert = makeCert({
    subject: [{ name: 'commonName', value: 'Bank of America, N.A.' }],
    issuer: [{ name: 'commonName', value: 'DigiCert Global G2 TLS RSA SHA256 2020 CA1' }],
    publicKey: k.publicKey,
    signingKey: k.privateKey,
    serial: '01',
  });
  const signed = await signPdfWithP12(sample(), p12Of(k.privateKey, [cert]), PASS);
  const [s] = await verifyPdfSignatures(signed);
  assert.ok(s, 'signature found');
  assert.equal(s.valid, true, 'the bytes are intact (crypto ok)');
  assert.equal(s.identityVerified, false, 'the identity is NOT verified');
  assert.equal(s.trust, 'unknown-issuer', 'issuer certificate not available → unknown issuer');
  assert.equal(s.verdict, 'unverified-identity', 'verdict is the yellow "identity not verified", never trusted');
  assert.equal(s.selfSigned, false);
});

test('SEC-2: a self-signed identity is intact but unverified', async () => {
  const p12 = Uint8Array.from(Buffer.from(await buildSelfSignedP12('Test Signer'), 'base64'));
  const signed = await signPdfWithP12(sample(), p12, 'casual-pdf', { signerName: 'Test Signer' });
  const [s] = await verifyPdfSignatures(signed);
  assert.equal(s.valid, true);
  assert.equal(s.selfSigned, true);
  assert.equal(s.trust, 'self-signed');
  assert.equal(s.identityVerified, false);
  assert.equal(s.verdict, 'unverified-identity');
});

test('SEC-2: a real chain verifies ONLY against a configured trust anchor; a fake root with the same name does not', async () => {
  const rootK = kp();
  const leafK = kp();
  const rootName = [{ name: 'commonName', value: 'Test Root CA' }];
  const root = makeCert({ subject: rootName, issuer: rootName, publicKey: rootK.publicKey, signingKey: rootK.privateKey, ca: true, serial: '0a' });
  const leaf = makeCert({
    subject: [{ name: 'commonName', value: 'Alice Example' }],
    issuer: rootName,
    publicKey: leafK.publicKey,
    signingKey: rootK.privateKey,
    serial: '0b',
    keyUsage: { digitalSignature: true, nonRepudiation: true },
  });
  const signed = await signPdfWithP12(sample(), p12Of(leafK.privateKey, [leaf, root]), PASS);

  const [noAnchor] = await verifyPdfSignatures(signed);
  assert.equal(noAnchor.valid, true);
  assert.equal(noAnchor.trust, 'untrusted-root', 'chain builds but its root is not trusted here');
  assert.equal(noAnchor.verdict, 'unverified-identity');
  assert.deepEqual(noAnchor.chain.map((c) => c.name), ['Alice Example', 'Test Root CA']);

  const rootPem = forge.pki.certificateToPem(root);
  const [trusted] = await verifyPdfSignatures(signed, { trustAnchors: [rootPem] });
  assert.equal(trusted.trust, 'trusted');
  assert.equal(trusted.identityVerified, true);
  assert.equal(trusted.verdict, 'trusted');

  // An impostor root with the SAME name but a different key must not anchor it.
  const fakeK = kp();
  const fakeRoot = makeCert({ subject: rootName, issuer: rootName, publicKey: fakeK.publicKey, signingKey: fakeK.privateKey, ca: true, serial: '0a' });
  const [fake] = await verifyPdfSignatures(signed, { trustAnchors: [forge.pki.certificateToPem(fakeRoot)] });
  assert.equal(fake.identityVerified, false, 'a same-name root with another key is not a trust anchor');
});

test('SEC-2: a certificate without signing key usage is invalid; one expired at signing time is not verified', async () => {
  const k = kp();
  const encOnly = makeCert({
    subject: [{ name: 'commonName', value: 'Enc Only' }],
    issuer: [{ name: 'commonName', value: 'Enc Only' }],
    publicKey: k.publicKey,
    signingKey: k.privateKey,
    serial: '02',
    keyUsage: { keyEncipherment: true },
  });
  const [s] = await verifyPdfSignatures(await signPdfWithP12(sample(), p12Of(k.privateKey, [encOnly]), PASS));
  assert.equal(s.keyUsageOk, false);
  assert.equal(s.verdict, 'invalid');

  const old = makeCert({
    subject: [{ name: 'commonName', value: 'Expired' }],
    issuer: [{ name: 'commonName', value: 'Expired' }],
    publicKey: k.publicKey,
    signingKey: k.privateKey,
    serial: '03',
    notBefore: new Date(Date.now() - 10 * 864e5),
    notAfter: new Date(Date.now() - 5 * 864e5),
  });
  const [e] = await verifyPdfSignatures(await signPdfWithP12(sample(), p12Of(k.privateKey, [old]), PASS));
  assert.equal(e.certValidAtSigning, false, 'certificate had expired when it signed');
  assert.notEqual(e.verdict, 'trusted');
});

test('SEC-3: a /ByteRange outside any signature dictionary is not a signature', async () => {
  const pdf = Buffer.from(sample());
  const fake = Buffer.concat([pdf, Buffer.from(`% <00> /ByteRange [0 ${pdf.length + 2} ${pdf.length + 7} 1]\n`)]);
  assert.deepEqual(await verifyPdfSignatures(new Uint8Array(fake)), []);
  // …nor is one inside an unsigned stream/string.
  assert.deepEqual(await verifyPdfSignatures(sample()), []);
});

test('SEC-4: bytes appended after signing → "changed after signing"', async () => {
  const p12 = Uint8Array.from(Buffer.from(await buildSelfSignedP12('Test Signer'), 'base64'));
  const signed = await signPdfWithP12(sample(), p12, 'casual-pdf', { signerName: 'Test Signer' });
  const [orig] = await verifyPdfSignatures(signed);
  assert.equal(orig.changedAfterSigning, false);
  assert.equal(orig.coversWholeDocument, true);

  const appended = Buffer.concat([Buffer.from(signed), Buffer.from('\n99 0 obj\n<< /Type /Annot /Subtype /Text /Contents (evil) >>\nendobj\n%%EOF\n')]);
  const [s] = await verifyPdfSignatures(new Uint8Array(appended));
  assert.equal(s.valid, true, 'the signed part itself is still intact');
  assert.equal(s.changedAfterSigning, true);
  assert.equal(s.coversWholeDocument, false);
  assert.equal(s.verdict, 'modified', 'headline verdict: changed after signing');
  assert.ok(s.laterChanges && s.laterChanges.objects >= 1 && s.laterChanges.annotations, 'later revision content is described');

  // Trailing whitespace only is not a change.
  const ws = Buffer.concat([Buffer.from(signed), Buffer.from('\r\n\n')]);
  const [w] = await verifyPdfSignatures(new Uint8Array(ws));
  assert.equal(w.changedAfterSigning, false);
});

test('SEC-4: a ByteRange planted in front of the signed file (wrapping) does not verify', async () => {
  const p12 = Uint8Array.from(Buffer.from(await buildSelfSignedP12('Test Signer'), 'base64'));
  const signed = Buffer.from(await signPdfWithP12(sample(), p12, 'casual-pdf', { signerName: 'Test Signer' }));
  const m = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(signed.toString('latin1'))!;
  const [a, b, c, d] = [+m[1], +m[2], +m[3], +m[4]];
  let pre = '';
  for (let i = 0; i < 3; i++) {
    const off = Buffer.byteLength(pre);
    pre = `%PDF-1.7\n% /ByteRange [${a + off} ${b} ${c + off} ${d}]\n`;
  }
  const wrapped = new Uint8Array(Buffer.concat([Buffer.from(pre), signed]));
  const sigs = await verifyPdfSignatures(wrapped);
  assert.ok(sigs.length >= 1, 'the real signature dictionary is still found');
  assert.ok(sigs.every((s) => s.verdict !== 'trusted' && s.verdict !== 'unverified-identity'), 'no wrapped signature reads as intact');
  assert.ok(sigs.every((s) => !s.valid));
});

test('BUG-16: /Name is the signer identity — the given name, or the certificate CN for an own .p12', async () => {
  const p12 = Uint8Array.from(Buffer.from(await buildSelfSignedP12('Dana Signer'), 'base64'));
  const [s] = await verifyPdfSignatures(await signPdfWithP12(sample(), p12, 'casual-pdf', { signerName: 'Dana Signer' }));
  assert.equal(s.contactName, 'Dana Signer');
  // Own certificate, no name given → the CN, never a document title / default.
  const [o] = await verifyPdfSignatures(await signPdfWithP12(sample(), p12, 'casual-pdf'));
  assert.equal(o.contactName, 'Dana Signer', 'own .p12 → /Name is the certificate CN');
  assert.equal(o.signerName, 'Dana Signer');
});
