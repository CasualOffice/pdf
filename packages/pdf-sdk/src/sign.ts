// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Certified PDF signing — a real, verifiable cryptographic signature.
 *
 * A stable **self-signed identity** (RSA-2048 key + X.509 certificate) is
 * generated on first use and persisted, then reused. On the **desktop** shell it
 * is stored in the native OS-keychain vault (encrypted at rest — see
 * `apps/shell/src-tauri/src/vault.rs`), reached via `window.__deskApp__`. On the
 * **web** build it lives in IndexedDB (off the synchronous localStorage surface).
 * A one-time migration lifts any legacy `localStorage` identity into the new
 * store and wipes the plaintext copy. Signing is
 * done with the in-policy JS stack (@signpdf + node-forge, MIT/BSD-3):
 *   1. `sign-placeholder.ts` appends a signature field + /ByteRange +
 *      zero-padded /Contents placeholder as a real INCREMENTAL update (new
 *      object revisions + a new xref section; original bytes preserved →
 *      decision #5 / UX-F2),
 *   2. @signpdf/signer-p12 builds a detached PKCS#7/CMS over the ByteRange and
 *      **embeds the signer certificate** (so any validator — Acrobat, or our own
 *      `@casualoffice/pdf/verify` — can show details and check it).
 *
 * The key is generated with WebCrypto (fast, non-blocking) and handed to forge
 * to build the cert + PKCS#12; forge's synchronous RSA keygen would freeze the
 * UI for seconds, so we avoid it. Self-signed means "cryptographically valid but
 * identity self-asserted" — a verifier trusts the signature, not the name.
 *
 * node-forge + @signpdf are heavy (~90 KB gz); this ships as the lazy
 * `@casualoffice/pdf/sign` subpath.
 */
import forge from 'node-forge';
import type { PlaceholderOptions } from './sign-placeholder.ts';

/** Legacy localStorage key prefix — the pre-vault web identity store. Retained
 *  only to migrate an existing identity into the native vault / IndexedDB. */
const STORE_PREFIX = 'casualpdf.identity.v1:';
/** IndexedDB store for the web build (survives a localStorage clear; async). */
const IDB_NAME = 'casualpdf-identity';
const IDB_STORE = 'p12';
/** Passphrase for the in-browser PKCS#12 (not a security boundary — the p12
 *  never leaves the browser; it just satisfies the p12 container format). */
const PASSPHRASE = 'casual-pdf';

export interface SignPdfOptions {
  pdf: Uint8Array;
  signerName?: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  /** See `SignWithP12Options.extraCheck`. */
  extraCheck?: (bytes: Uint8Array) => Promise<void>;
}

function binString(u8: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return s;
}

function pemFromPkcs8(pkcs8: Uint8Array): string {
  const b64 = forge.util.encode64(binString(pkcs8)).replace(/(.{64})/g, '$1\n');
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
}

/** Build a fresh self-signed identity → base64 PKCS#12. Node + browser (WebCrypto).
 *  Exported so headless callers (the MCP server) can mint a throwaway identity. */
export async function buildSelfSignedP12(commonName: string): Promise<string> {
  // WebCrypto keygen: fast and off the render path (forge's sync keygen isn't).
  const kp = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
  // forge parses PKCS#8 ("BEGIN PRIVATE KEY") directly.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const privateKey = forge.pki.privateKeyFromPem(pemFromPkcs8(pkcs8)) as any;
  const publicKey = forge.pki.setRsaPublicKey(privateKey.n, privateKey.e);

  const cert = forge.pki.createCertificate();
  cert.publicKey = publicKey;
  // Random 16-byte positive serial (leading 0 avoids a negative INTEGER).
  const rnd = new Uint8Array(16);
  crypto.getRandomValues(rnd);
  cert.serialNumber = '00' + Array.from(rnd, (b) => b.toString(16).padStart(2, '0')).join('');
  const now = new Date();
  cert.validity.notBefore = new Date(now.getTime() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(now.getFullYear() + 10, now.getMonth(), now.getDate());
  const attrs = [
    { name: 'commonName', value: commonName },
    { name: 'organizationName', value: 'Casual PDF (self-signed)' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
  ]);
  cert.sign(privateKey, forge.md.sha256.create());

  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(privateKey, [cert], PASSPHRASE, { algorithm: '3des' });
  return forge.util.encode64(forge.asn1.toDer(p12Asn1).getBytes());
}

function decodeP12(b64: string): Uint8Array {
  return Uint8Array.from(forge.util.decode64(b64), (c) => c.charCodeAt(0));
}

/** Read the legacy browser-localStorage identity for a name (pre-vault). */
function readLegacyIdentity(commonName: string): string | null {
  try {
    return localStorage.getItem(STORE_PREFIX + commonName);
  } catch {
    return null;
  }
}
/** Wipe the legacy plaintext identity once it has been migrated. */
function clearLegacyIdentity(commonName: string): void {
  try {
    localStorage.removeItem(STORE_PREFIX + commonName);
  } catch {
    /* ignore */
  }
}

// ── Web fallback: IndexedDB ─────────────────────────────────────────────────
function idbOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('idb open failed'));
  });
}
async function idbGet(commonName: string): Promise<string | null> {
  const db = await idbOpen();
  try {
    return await new Promise<string | null>((resolve, reject) => {
      const r = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(commonName);
      r.onsuccess = () => resolve((r.result as string | undefined) ?? null);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
async function idbPut(commonName: string, b64: string): Promise<void> {
  const db = await idbOpen();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(b64, commonName);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/**
 * Get (or lazily create + persist) the stable self-signed identity for a name.
 *
 * Desktop → native OS-keychain vault (`window.__deskApp__`). Web → IndexedDB,
 * falling back to localStorage only when IndexedDB is unavailable (private mode).
 * Either path migrates a legacy `localStorage` identity in on first use and
 * wipes the plaintext copy.
 */
async function getIdentityP12(commonName: string): Promise<Uint8Array> {
  // Desktop: native, encrypted-at-rest OS keychain.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const desk = (globalThis as any).__deskApp__;
  if (desk?.identityGet && desk?.identitySet) {
    let b64: string | null = null;
    try {
      b64 = await desk.identityGet(commonName);
    } catch {
      b64 = null;
    }
    if (!b64) {
      b64 = readLegacyIdentity(commonName) ?? (await buildSelfSignedP12(commonName));
      try {
        await desk.identitySet(commonName, b64);
        clearLegacyIdentity(commonName); // migrated into the keychain
      } catch {
        /* vault write failed — the identity is still valid for this call. */
      }
    }
    return decodeP12(b64);
  }

  // Web: IndexedDB, migrating from the legacy localStorage key if present.
  const existing = await idbGet(commonName).catch(() => null);
  if (existing) return decodeP12(existing);

  const b64 = readLegacyIdentity(commonName) ?? (await buildSelfSignedP12(commonName));
  try {
    await idbPut(commonName, b64);
    clearLegacyIdentity(commonName); // migrated into IndexedDB → drop plaintext
  } catch {
    // IndexedDB unavailable (private mode) — keep it in localStorage so it persists.
    try {
      localStorage.setItem(STORE_PREFIX + commonName, b64);
    } catch {
      /* ephemeral — still valid for this call. */
    }
  }
  return decodeP12(b64);
}

/** Sign a PDF with the stable self-signed identity and return the signed bytes. */
/**
 * Sign a PDF with a caller-supplied PKCS#12 identity (bytes + passphrase) as an
 * incremental update. The in-policy JS core (@signpdf + node-forge); no vault, no
 * DOM — usable from Node (the MCP server) or the browser. `signPdf` below wraps
 * this with the web vault identity.
 */
export async function signPdfWithP12(
  pdf: Uint8Array,
  p12: Uint8Array,
  passphrase: string,
  opts: SignWithP12Options = {},
): Promise<Uint8Array> {
  const [signpdfMod, signerMod, verifyMod] = await Promise.all([
    import('@signpdf/signpdf'),
    import('@signpdf/signer-p12'),
    import('./verify.ts'),
  ]);
  // These are CJS packages: depending on the bundler's interop (Vite, esbuild —
  // the published dist —, webpack, raw Node) their exports arrive either as named
  // bindings or only under `default`. Accept both.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cjs = <T,>(m: any, name: string): T => (m[name] ?? m.default?.[name]) as T;
  const P12Signer = cjs<typeof import('@signpdf/signer-p12').P12Signer>(signerMod, 'P12Signer');
  // Construct a signer from the SignPdf class — resolves across ESM/CJS interop
  // (the browser bundle vs raw Node, where the ready instance is buried).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod = signpdfMod as any;
  const SignPdf = mod.SignPdf ?? mod.default?.SignPdf;
  const signpdf = SignPdf ? new SignPdf() : (mod.default?.default ?? mod.default ?? mod);
  // The signer's identity is the name the user gave, else the certificate's own
  // CN — never a document title or a product default (BUG-16).
  const signerName = opts.signerName?.trim() || p12CommonName(p12, passphrase) || 'Unknown signer';

  const placeholderOpts: PlaceholderOptions = {
    reason: opts.reason ?? 'Signed in Casual PDF',
    contactInfo: opts.contactInfo ?? signerName,
    name: signerName,
    location: opts.location ?? '',
    signatureLength: 8192,
  };
  const { bytes: withPlaceholder, base } = await addPlaceholder(pdf, placeholderOpts);
  const priorSigs = await verifyMod.verifyPdfSignatures(base);

  const signer = new P12Signer(Buffer.from(p12), { passphrase });
  const signed = new Uint8Array(await signpdf.sign(Buffer.from(withPlaceholder), signer));
  // Fail closed: never hand back a file other readers would see as broken or
  // unsigned (FUN-22/23).
  await checkSignedOutput(base, signed, priorSigs, opts.extraCheck);
  return signed;
}

export interface SignWithP12Options {
  signerName?: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  /** Extra fail-closed check on the signed bytes (the web app passes "PDFium
   *  opens it and sees the same pages"). Throw to refuse the output. */
  extraCheck?: (bytes: Uint8Array) => Promise<void>;
}

/** The subject CN of the (first key-matching) certificate in a PKCS#12, or null. */
export function p12CommonName(p12: Uint8Array, passphrase: string): string | null {
  try {
    const asn1 = forge.asn1.fromDer(forge.util.binary.raw.encode(p12));
    const bag = forge.pkcs12.pkcs12FromAsn1(asn1, passphrase);
    const certs = bag.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
    const keys = bag.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const key = keys[0]?.key as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const match = certs.find((b) => key && (b.cert?.publicKey as any)?.n?.equals?.(key.n)) ?? certs[0];
    const cn = match?.cert?.subject.getField('CN')?.value as string | undefined;
    return cn?.trim() || null;
  } catch {
    return null;
  }
}

/** Matches an existing signature dictionary (`/Type /Sig` or a `/ByteRange`). */
const SIG_RE = /\/ByteRange\s*\[|\/Type\s*\/Sig\b/;

/**
 * Add the signature placeholder as an incremental update (`sign-placeholder.ts`
 * — a real object writer over pdf-lib's parser; classic xref tables AND xref
 * streams / object streams). Only when the file's own cross-reference chain is
 * damaged AND it carries no signature yet is it normalised once (pdf-lib full
 * rewrite, content unchanged) and the placeholder appended to that. A file that
 * is ALREADY signed is never rewritten (that would break the existing
 * signature); we say so instead.
 */
async function addPlaceholder(pdf: Uint8Array, opts: PlaceholderOptions): Promise<{ bytes: Uint8Array; base: Uint8Array }> {
  const { addSignaturePlaceholder, PlaceholderError } = await import('./sign-placeholder.ts');
  try {
    return { bytes: (await addSignaturePlaceholder(pdf, opts)).bytes, base: pdf };
  } catch (first) {
    if (!(first instanceof PlaceholderError) || first.code !== 'damaged') throw first;
    if (SIG_RE.test(latin1Head(pdf))) {
      throw new Error('This PDF is already signed, but its cross-reference table is damaged, so another signature can’t be added without breaking the first one.');
    }
    const { PDFDocument } = await import('pdf-lib');
    let normal: Uint8Array;
    try {
      const doc = await PDFDocument.load(pdf, { updateMetadata: false });
      normal = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
    } catch {
      throw first;
    }
    return { bytes: (await addSignaturePlaceholder(normal, opts)).bytes, base: normal };
  }
}

function latin1Head(u8: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, Math.min(u8.length, i + 8192)));
  return s;
}

/** The signed file failed the post-signing check; nothing should be saved. */
export class SignatureCheckError extends Error {
  constructor(detail: string) {
    super(`Signing stopped: the signed file didn’t pass the safety check (${detail}). Nothing was saved — your document is unchanged.`);
    this.name = 'SignatureCheckError';
  }
}

/**
 * Re-read a freshly signed file the way other readers will, and refuse it unless
 * it is right (audit FUN-22 / FUN-23 — the old writer produced files no reader
 * could see a signature in, while we reported "Certified"):
 *
 *   1. the original bytes are an exact prefix (incremental update);
 *   2. pdf-lib parses it with no invalid objects (when the source parsed cleanly);
 *   3. every form field of the source is still in /AcroForm /Fields, every source
 *      annotation of page 1 is still in its /Annots, plus the new field;
 *   4. our verifier finds exactly one more signature, reachable from the form,
 *      cryptographically valid and covering the whole file;
 *   5. every signature that was valid before is still valid.
 *
 * `extraCheck` (e.g. "PDFium opens it") runs last. Throws `SignatureCheckError`.
 */
export async function checkSignedOutput(
  base: Uint8Array,
  signed: Uint8Array,
  priorSigs: Awaited<ReturnType<typeof import('./verify.ts').verifyPdfSignatures>>,
  extraCheck?: (bytes: Uint8Array) => Promise<void>,
): Promise<void> {
  if (signed.length <= base.length) throw new SignatureCheckError('the output is not longer than the input');
  for (let i = 0; i < base.length; i++) {
    if (signed[i] !== base[i]) throw new SignatureCheckError('the original bytes were changed');
  }
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } = await import('pdf-lib');
  const strictOk = async (b: Uint8Array) => {
    try {
      await PDFDocument.load(b, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: true });
      return true;
    } catch {
      return false;
    }
  };
  if ((await strictOk(base)) && !(await strictOk(signed))) throw new SignatureCheckError('the file has a syntax error');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const refsOf = async (b: Uint8Array): Promise<{ fields: Set<string>; annots: Set<string> }> => {
    const doc = await PDFDocument.load(b, { ignoreEncryption: true, updateMetadata: false });
    const ctx = doc.context;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const resolve = (o: any) => (o instanceof PDFRef ? ctx.lookup(o) : o);
    const key = (o: unknown) => (o instanceof PDFRef ? `${o.objectNumber} ${o.generationNumber}` : 'direct');
    const acro = resolve(doc.catalog.get(PDFName.of('AcroForm')));
    const fields = acro instanceof PDFDict ? resolve(acro.get(PDFName.of('Fields'))) : null;
    const annots = resolve(doc.getPages()[0]?.node.get(PDFName.of('Annots')));
    return {
      fields: new Set(fields instanceof PDFArray ? fields.asArray().map(key) : []),
      annots: new Set(annots instanceof PDFArray ? annots.asArray().map(key) : []),
    };
  };
  let before, after;
  try {
    before = await refsOf(base);
    after = await refsOf(signed);
  } catch {
    throw new SignatureCheckError('the signed file can’t be read back');
  }
  for (const f of before.fields) if (!after.fields.has(f)) throw new SignatureCheckError('a form field was lost');
  for (const a of before.annots) if (!after.annots.has(a)) throw new SignatureCheckError('an annotation was lost');
  if (after.fields.size !== before.fields.size + 1) throw new SignatureCheckError('the signature field is not in the form');

  const { verifyPdfSignatures } = await import('./verify.ts');
  const sigs = await verifyPdfSignatures(signed);
  if (sigs.length !== priorSigs.length + 1) throw new SignatureCheckError(`expected ${priorSigs.length + 1} signature(s), found ${sigs.length}`);
  // "Intact" = the bytes and the cryptography check out. (Key usage is a
  // property of the certificate the user chose; the verifier reports it.)
  const intact = (s: (typeof sigs)[number]) => s.byteRangeValid && s.digestValid && s.signatureValid;
  const whole = sigs.filter((s) => s.coversWholeDocument && intact(s));
  if (whole.length !== 1) throw new SignatureCheckError('the new signature does not verify');
  const validBefore = priorSigs.filter(intact).length;
  const validAfter = sigs.filter((s) => intact(s) && !s.coversWholeDocument).length;
  if (validAfter < validBefore) throw new SignatureCheckError('an earlier signature no longer verifies');
  if (extraCheck) {
    try {
      await extraCheck(signed);
    } catch (e) {
      throw new SignatureCheckError(e instanceof Error ? e.message : String(e));
    }
  }
}

export async function signPdf({
  pdf,
  signerName = 'Casual PDF Signer',
  reason = 'Signed in Casual PDF',
  location,
  contactInfo,
  extraCheck,
}: SignPdfOptions): Promise<Uint8Array> {
  const p12 = await getIdentityP12(signerName);
  return signPdfWithP12(pdf, p12, PASSPHRASE, { signerName, reason, location, contactInfo, extraCheck });
}
