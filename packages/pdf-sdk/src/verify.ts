// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Read-side signature verification — the counterpart to sign.ts.
 *
 * Three questions, answered SEPARATELY (a green tick needs all three):
 *
 *   1. Is it a signature at all?  Only signature dictionaries reachable from the
 *      document structure count (AcroForm `/FT /Sig` fields and signature
 *      widgets) — a `/ByteRange` in a comment or a stream is not one.
 *   2. Are the signed bytes intact?  The `/ByteRange` must start at 0, its gap
 *      must be EXACTLY the `/Contents` hex string, the content digest must match
 *      the PKCS#7 messageDigest, the signature over the signed attributes must
 *      verify under the signer certificate (picked by issuer + serial, not
 *      "the first certificate"), and that certificate must allow signing (key
 *      usage). Bytes after the signed range = "changed after signing".
 *   3. Is the signer who they say they are?  The certificate chain is built from
 *      the certificates embedded in the signature, every link's signature is
 *      checked, and it must end at a TRUST ANCHOR the caller configured. We ship
 *      no CA list, so by default no identity is "verified": a self-signed or an
 *      unknown-issuer certificate is reported as "intact, but the signer's
 *      identity is NOT verified" — anyone can type any name into a certificate.
 *
 * node-forge (BSD-3) + pdf-lib (MIT) are heavy, so this ships as the lazy
 * `@casualoffice/pdf/verify` subpath and dynamic-imports both.
 */

/** How far the signer's identity could be established. */
export type SignatureTrust =
  /** Chain validated to a configured trust anchor. */
  | 'trusted'
  /** Issuer == subject: the signer made the certificate themselves. */
  | 'self-signed'
  /** The issuer's certificate is not embedded (and not an anchor) → can't check it. */
  | 'unknown-issuer'
  /** The chain builds and checks out, but ends at a root nobody here trusts. */
  | 'untrusted-root'
  /** A link in the chain does not verify (wrong key, not a CA, too deep). */
  | 'chain-invalid';

/** The headline, in priority order: invalid > modified > identity. */
export type SignatureVerdict =
  /** Intact, covers the whole file, identity chained to a trust anchor. */
  | 'trusted'
  /** Intact and covers the whole file, but the identity is not verified. */
  | 'unverified-identity'
  /** The signed part is intact, but bytes were added after signing. */
  | 'modified'
  /** Digest / signature / ByteRange structure / key usage failed. */
  | 'invalid'
  /** A signature dictionary we could not parse. */
  | 'unreadable';

export interface CertSummary {
  name: string;
  issuer: string;
  validFrom: string;
  validTo: string;
}

export interface LaterChanges {
  /** Indirect objects written after the signed range. */
  objects: number;
  /** The appended part adds another signature (a countersignature). */
  signatures: boolean;
  /** The appended part touches annotations / form widgets. */
  annotations: boolean;
  /** Bytes appended after the signed range. */
  bytes: number;
}

export interface SignatureInfo {
  /** 1-based index of the signature in the file (first found = 1). */
  index: number;
  /** Signer certificate subject Common Name (falls back to O/OU/email). */
  signerName: string;
  /** Issuer Common Name (who CLAIMS to vouch for the signer — not checked unless `trust === 'trusted'`). */
  issuerName: string;
  /** Certificate serial number (hex). */
  serialNumber: string;
  /** Certificate validity window (ISO strings). */
  certValidFrom: string;
  certValidTo: string;
  /** Signing time from the PKCS#7 signingTime attribute (ISO), or null. Claimed by the signer. */
  signedAt: string | null;
  /** Optional PDF signature-dictionary fields. */
  reason: string | null;
  location: string | null;
  contactName: string | null;
  /** Digest algorithm used (e.g. "SHA-256"). */
  digestAlgorithm: string;
  /** SHA-1 (or MD5) — collision-prone, flagged. */
  weakDigest: boolean;
  /** messageDigest attribute == hash of the ByteRange bytes. */
  digestValid: boolean;
  /** The signature over the signed attributes verifies under the signer's key. */
  signatureValid: boolean;
  /** ByteRange starts at 0, its gap is exactly the /Contents string, numbers sane. */
  byteRangeValid: boolean;
  /** The signer certificate allows digital signatures (no keyUsage = allowed). */
  keyUsageOk: boolean;
  /** Issuer == subject. */
  selfSigned: boolean;
  /** How far the identity could be established (see SignatureTrust). */
  trust: SignatureTrust;
  /** `trust === 'trusted'` AND the certificate was valid at signing time. */
  identityVerified: boolean;
  /** The certificate chain as built (signer first). */
  chain: CertSummary[];
  /** The ByteRange covers the whole file (trailing whitespace tolerated). */
  coversWholeDocument: boolean;
  /** Non-whitespace bytes follow the signed range. */
  changedAfterSigning: boolean;
  /** What the bytes after the signed range contain (null when unchanged). */
  laterChanges: LaterChanges | null;
  /** Certificate valid at the (claimed) signing time, or now if no time. */
  certValidAtSigning: boolean;
  /** Certificate not expired right now (informational). */
  certCurrentlyValid: boolean;
  /** Cryptographically intact: digest + signature + ByteRange structure + key usage. */
  valid: boolean;
  /** The single headline to show. */
  verdict: SignatureVerdict;
}

export interface VerifyOptions {
  /** Trusted root (or intermediate) certificates, PEM text or DER bytes. None by default. */
  trustAnchors?: (string | Uint8Array)[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Forge = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cert = any;

interface SigDict {
  byteRange: number[] | null;
  contents: Uint8Array | null;
  reason: string | null;
  location: string | null;
  name: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mdForOid(forge: Forge, oid: string): { md: any; label: string } | null {
  const map: Record<string, [() => unknown, string]> = {
    '1.3.14.3.2.26': [forge.md.sha1.create, 'SHA-1'],
    '2.16.840.1.101.3.4.2.1': [forge.md.sha256.create, 'SHA-256'],
    '2.16.840.1.101.3.4.2.2': [forge.md.sha384.create, 'SHA-384'],
    '2.16.840.1.101.3.4.2.3': [forge.md.sha512.create, 'SHA-512'],
  };
  const e = map[oid];
  return e ? { md: e[0](), label: e[1] } : null;
}

/** ISO string from a Date, or null if it's missing/invalid (never throws). */
function isoSafe(d: Date | null | undefined): string | null {
  return d instanceof Date && !isNaN(d.getTime()) ? d.toISOString() : null;
}

function certCN(name: Cert): string {
  const field = (t: string) => name.getField(t)?.value as string | undefined;
  return field('CN') || field('O') || field('OU') || field('E') || field('emailAddress') || '(unnamed)';
}

function certDer(forge: Forge, c: Cert): string {
  return forge.asn1.toDer(forge.pki.certificateToAsn1(c)).getBytes();
}
function dnDer(forge: Forge, dn: Cert): string {
  return forge.asn1.toDer(forge.pki.distinguishedNameToAsn1(dn)).getBytes();
}
const stripHex = (h: string) => h.toLowerCase().replace(/^0+/, '');

function summary(c: Cert): CertSummary {
  return {
    name: certCN(c.subject),
    issuer: certCN(c.issuer),
    validFrom: isoSafe(c.validity.notBefore) ?? '',
    validTo: isoSafe(c.validity.notAfter) ?? '',
  };
}

function validAt(c: Cert, t: number): boolean {
  return t >= c.validity.notBefore.getTime() && t <= c.validity.notAfter.getTime();
}

/** keyUsage present → must allow digitalSignature or nonRepudiation. */
function signingUsageOk(c: Cert): boolean {
  const ku = c.getExtension?.('keyUsage');
  if (!ku) return true;
  return !!(ku.digitalSignature || ku.nonRepudiation);
}

/** An issuing certificate must be a CA (basicConstraints cA) and, if it has a
 *  keyUsage, allow keyCertSign. */
function canIssue(c: Cert): boolean {
  const bc = c.getExtension?.('basicConstraints');
  if (!bc || !bc.cA) return false;
  const ku = c.getExtension?.('keyUsage');
  return !ku || !!ku.keyCertSign;
}

/** Does `issuer` validly sign `child`? (name match + signature check, never throws) */
function issues(forge: Forge, issuer: Cert, child: Cert): boolean {
  try {
    if (dnDer(forge, issuer.subject) !== dnDer(forge, child.issuer)) return false;
    return !!issuer.verify(child);
  } catch {
    return false;
  }
}

/**
 * Build the chain signer → … → root from the embedded certificates and the
 * trust anchors, checking every link. Trust = some certificate on the path is
 * byte-identical to an anchor (a same-NAME certificate with another key is not).
 */
function buildChain(forge: Forge, signer: Cert, pool: Cert[], anchors: Cert[], at: number): { trust: SignatureTrust; chain: Cert[]; chainTimeOk: boolean } {
  const anchorDers = new Set(anchors.map((a) => certDer(forge, a)));
  const chain: Cert[] = [signer];
  const isAnchor = (c: Cert) => anchorDers.has(certDer(forge, c));
  let cur = signer;
  for (let depth = 0; depth < 10; depth++) {
    if (isAnchor(cur)) {
      return { trust: 'trusted', chain, chainTimeOk: chain.every((c) => validAt(c, at)) };
    }
    const selfIssued = dnDer(forge, cur.subject) === dnDer(forge, cur.issuer);
    if (selfIssued) {
      if (!issues(forge, cur, cur)) return { trust: 'chain-invalid', chain, chainTimeOk: false };
      return { trust: chain.length === 1 ? 'self-signed' : 'untrusted-root', chain, chainTimeOk: chain.every((c) => validAt(c, at)) };
    }
    const candidates = [...anchors, ...pool].filter((c) => c !== cur && dnDer(forge, c.subject) === dnDer(forge, cur.issuer));
    if (!candidates.length) return { trust: 'unknown-issuer', chain, chainTimeOk: chain.every((c) => validAt(c, at)) };
    const next = candidates.find((c) => issues(forge, c, cur) && canIssue(c));
    if (!next) return { trust: 'chain-invalid', chain, chainTimeOk: false };
    if (chain.includes(next)) return { trust: 'chain-invalid', chain, chainTimeOk: false };
    chain.push(next);
    cur = next;
  }
  return { trust: 'chain-invalid', chain, chainTimeOk: false };
}

function parseAnchor(forge: Forge, a: string | Uint8Array): Cert | null {
  try {
    if (typeof a === 'string') return forge.pki.certificateFromPem(a);
    return forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.binary.raw.encode(a)));
  } catch {
    return null;
  }
}

/** Byte-exact 1:1 binary string, in chunks (no call-stack limit). */
function rawEncode(u8: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, Array.from(u8.subarray(i, Math.min(u8.length, i + 8192))));
  return s;
}

const isWs = (b: number) => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09 || b === 0x0c || b === 0x00;

/** Describe what follows the signed range (an incremental update, usually). */
function describeLater(pdf: Uint8Array, from: number): LaterChanges | null {
  let i = from;
  while (i < pdf.length && isWs(pdf[i])) i++;
  if (i >= pdf.length) return null;
  let tail = '';
  for (let k = i; k < pdf.length; k += 8192) tail += String.fromCharCode(...pdf.subarray(k, Math.min(pdf.length, k + 8192)));
  return {
    objects: (tail.match(/\d+\s+\d+\s+obj\b/g) || []).length,
    signatures: /\/ByteRange\s*\[|\/Type\s*\/Sig\b/.test(tail),
    annotations: /\/Type\s*\/Annot\b|\/Subtype\s*\/Widget\b|\/Annots\b/.test(tail),
    bytes: pdf.length - from,
  };
}

/**
 * Collect the signature dictionaries the DOCUMENT STRUCTURE points at: the /V of
 * every `/FT /Sig` field (AcroForm tree, inherited /FT honoured) and of every
 * signature widget on a page. Returns null if the file can't be parsed.
 */
async function findSignatureDicts(pdf: Uint8Array): Promise<SigDict[] | null> {
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFNumber, PDFString, PDFHexString } = await import('pdf-lib');
  let doc;
  try {
    doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    return null;
  }
  const ctx = doc.context;
  const N = (k: string) => PDFName.of(k);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const resolve = (o: any) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const str = (o: any): string | null => {
    const v = resolve(o);
    return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : null;
  };
  const seen = new Set<unknown>();
  const out: SigDict[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const takeSig = (vRaw: any) => {
    const v = resolve(vRaw);
    if (!(v instanceof PDFDict) || seen.has(v)) return;
    seen.add(v);
    const br = resolve(v.get(N('ByteRange')));
    const ct = resolve(v.get(N('Contents')));
    let byteRange: number[] | null = null;
    if (br instanceof PDFArray) {
      const nums = br.asArray().map(resolve);
      if (nums.length === 4 && nums.every((n) => n instanceof PDFNumber)) byteRange = nums.map((n) => (n as { asNumber(): number }).asNumber());
    }
    const contents = ct instanceof PDFHexString || ct instanceof PDFString ? ct.asBytes() : null;
    if (!byteRange && !contents) return; // an unsigned /Sig field
    out.push({ byteRange, contents, reason: str(v.get(N('Reason'))), location: str(v.get(N('Location'))), name: str(v.get(N('Name'))) });
  };
  // AcroForm field tree.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const walk = (nodeRaw: any, inheritedFT: string | null, depth: number) => {
    const node = resolve(nodeRaw);
    if (!(node instanceof PDFDict) || depth > 32 || seen.has(node)) return;
    const ftObj = resolve(node.get(N('FT')));
    const ft = ftObj instanceof PDFName ? ftObj.decodeText() : inheritedFT;
    if (ft === 'Sig' && node.has(N('V'))) takeSig(node.get(N('V')));
    const kids = resolve(node.get(N('Kids')));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) walk(k, ft, depth + 1);
  };
  try {
    const af = resolve(doc.catalog.get(N('AcroForm')));
    if (af instanceof PDFDict) {
      const fields = resolve(af.get(N('Fields')));
      if (fields instanceof PDFArray) for (const f of fields.asArray()) walk(f, null, 0);
    }
    // Signature widgets reachable from pages (some writers forget /Fields).
    for (const page of doc.getPages()) {
      const annots = resolve(page.node.get(N('Annots')));
      if (!(annots instanceof PDFArray)) continue;
      for (const a of annots.asArray()) {
        const ad = resolve(a);
        if (!(ad instanceof PDFDict)) continue;
        // Widget may carry /FT itself or inherit from its /Parent.
        let ft: string | null = null;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let n: any = ad;
        for (let d = 0; n instanceof PDFDict && d < 32; d++) {
          const f = resolve(n.get(N('FT')));
          if (f instanceof PDFName) { ft = f.decodeText(); break; }
          n = resolve(n.get(N('Parent')));
        }
        if (ft === 'Sig') {
          const v = ad.get(N('V')) ?? (n instanceof PDFDict ? n.get(N('V')) : undefined);
          if (v) takeSig(v);
        }
      }
    }
  } catch {
    /* partial structure — keep what we found */
  }
  return out;
}

/** Parse and verify all signatures in a PDF. Returns [] if none. */
export async function verifyPdfSignatures(pdf: Uint8Array, options: VerifyOptions = {}): Promise<SignatureInfo[]> {
  const forge = (await import('node-forge')).default;
  const dicts = await findSignatureDicts(pdf);
  if (!dicts) return [];
  const anchors = (options.trustAnchors ?? []).map((a) => parseAnchor(forge, a)).filter(Boolean) as Cert[];
  const results: SignatureInfo[] = [];

  for (let i = 0; i < dicts.length; i++) {
    const sd = dicts[i];
    const unreadable = (why: string): SignatureInfo => {
      if (typeof console !== 'undefined') console.warn('[verify] signature unreadable:', why);
      return {
        index: i + 1,
        signerName: '(unreadable)',
        issuerName: '',
        serialNumber: '',
        certValidFrom: '',
        certValidTo: '',
        signedAt: null,
        reason: sd.reason,
        location: sd.location,
        contactName: sd.name,
        digestAlgorithm: '',
        weakDigest: false,
        digestValid: false,
        signatureValid: false,
        byteRangeValid: false,
        keyUsageOk: false,
        selfSigned: false,
        trust: 'chain-invalid',
        identityVerified: false,
        chain: [],
        coversWholeDocument: false,
        changedAfterSigning: false,
        laterChanges: null,
        certValidAtSigning: false,
        certCurrentlyValid: false,
        valid: false,
        verdict: 'unreadable',
      };
    };
    if (!sd.byteRange || !sd.contents) {
      results.push(unreadable('missing /ByteRange or /Contents'));
      continue;
    }
    const [a, b, c, d] = sd.byteRange;
    const len = pdf.length;
    // ── ByteRange structure: [0, b] + [c, d], the gap is exactly <hex Contents>.
    let byteRangeValid =
      [a, b, c, d].every((n) => Number.isInteger(n) && n >= 0) && a === 0 && b > 0 && d >= 0 && a + b < c && c + d <= len;
    if (byteRangeValid) {
      if (pdf[a + b] !== 0x3c /* < */ || pdf[c - 1] !== 0x3e /* > */) byteRangeValid = false;
      else {
        let hex = '';
        for (let k = a + b + 1; k < c - 1; k++) {
          const ch = pdf[k];
          const isHex = (ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66);
          if (!isHex) { byteRangeValid = false; break; }
          hex += String.fromCharCode(ch);
        }
        if (byteRangeValid) {
          // The gap must be THIS dictionary's /Contents (not some other string).
          const want = Array.from(sd.contents, (x) => x.toString(16).padStart(2, '0')).join('');
          const got = (hex.length % 2 ? hex + '0' : hex).toLowerCase();
          if (got !== want) byteRangeValid = false;
        }
      }
    }
    // Signed bytes = whole range; read them even when the structure is off so the
    // details still show (the verdict is invalid either way).
    const safeB = Math.max(0, Math.min(b, len - Math.max(0, a)));
    const safeD = Math.max(0, Math.min(d, len - Math.max(0, c)));
    const signed = new Uint8Array(safeB + safeD);
    signed.set(pdf.subarray(a, a + safeB), 0);
    signed.set(pdf.subarray(c, c + safeD), safeB);
    // Feed forge a byte-exact 1:1 binary string. NOT TextDecoder('latin1') — the
    // WHATWG "latin1" label decodes as windows-1252 in browsers (0x80–0x9F remap
    // to other code points), which corrupts the hash input for binary PDF bytes.
    // (Chunked: forge's encode spreads the whole array into one call and
    // overflows the stack on files over ~100 KB.)
    const signedBin = rawEncode(signed);
    const end = c + d;
    const laterChanges = byteRangeValid ? describeLater(pdf, end) : null;
    const changedAfterSigning = !!laterChanges;

    try {
      const der = forge.util.binary.raw.encode(sd.contents);
      // The /Contents placeholder is zero-padded well past the actual DER, so
      // allow trailing bytes (parseAllBytes:false) instead of erroring on them.
      const asn1 = forge.asn1.fromDer(der, { strict: false, parseAllBytes: false } as never);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const p7 = forge.pkcs7.messageFromAsn1(asn1) as any;
      const cap = p7.rawCapture;
      const certs: Cert[] = p7.certificates ?? [];
      if (!cap || !certs.length) { results.push(unreadable('no certificates / signer info')); continue; }

      // Signer certificate = the one matching SignerInfo issuer + serial.
      const wantIssuer = cap.issuer ? forge.asn1.toDer(cap.issuer).getBytes() : null;
      const wantSerial = cap.serial != null ? stripHex(forge.util.bytesToHex(cap.serial)) : null;
      const cert = certs.find(
        (x) => wantIssuer != null && wantSerial != null && dnDer(forge, x.issuer) === wantIssuer && stripHex(x.serialNumber) === wantSerial,
      );
      if (!cert) { results.push(unreadable('signer certificate (issuer+serial) not embedded')); continue; }

      const digOid = forge.asn1.derToOid(cap.digestAlgorithm);
      const dig = mdForOid(forge, digOid);

      // (1) content digest: hash the signed bytes, compare to messageDigest attr.
      let digestValid = false;
      let signedAt: string | null = null;
      const attrs = cap.authenticatedAttributes || [];
      if (dig) {
        dig.md.update(signedBin);
        const computed = dig.md.digest().getBytes();
        for (const attr of attrs) {
          const oid = forge.asn1.derToOid(attr.value[0].value);
          if (oid === forge.pki.oids.messageDigest) {
            digestValid = attr.value[1].value[0].value === computed;
          } else if (oid === forge.pki.oids.signingTime) {
            const t = attr.value[1].value[0];
            try {
              const dt = t.type === forge.asn1.Type.UTCTIME ? forge.asn1.utcTimeToDate(t.value) : forge.asn1.generalizedTimeToDate(t.value);
              signedAt = isoSafe(dt);
            } catch {
              /* leave signedAt null */
            }
          }
        }
      }

      // (2) signature over the signed attributes (rebuilt as an explicit DER SET).
      let signatureValid = false;
      if (dig && attrs.length && cap.signature) {
        const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs);
        const attrMd = mdForOid(forge, digOid)!.md;
        attrMd.update(forge.asn1.toDer(set).getBytes());
        try {
          signatureValid = cert.publicKey.verify(attrMd.digest().getBytes(), cap.signature);
        } catch {
          signatureValid = false;
        }
      }

      // (3) identity: chain + anchors, validity at the (claimed) signing time.
      const now = Date.now();
      const at = signedAt ? new Date(signedAt).getTime() : now;
      const { trust, chain, chainTimeOk } = buildChain(forge, cert, certs, anchors, at);
      const keyUsageOk = signingUsageOk(cert);
      const certValidAtSigning = validAt(cert, at);
      const valid = digestValid && signatureValid && byteRangeValid && keyUsageOk;
      const identityVerified = trust === 'trusted' && certValidAtSigning && chainTimeOk;
      const verdict: SignatureVerdict = !valid
        ? 'invalid'
        : changedAfterSigning
          ? 'modified'
          : identityVerified
            ? 'trusted'
            : 'unverified-identity';

      results.push({
        index: i + 1,
        signerName: certCN(cert.subject),
        issuerName: certCN(cert.issuer),
        serialNumber: cert.serialNumber,
        certValidFrom: isoSafe(cert.validity.notBefore) ?? '',
        certValidTo: isoSafe(cert.validity.notAfter) ?? '',
        signedAt,
        reason: sd.reason,
        location: sd.location,
        contactName: sd.name,
        digestAlgorithm: dig?.label || digOid,
        weakDigest: !dig || dig.label === 'SHA-1',
        digestValid,
        signatureValid,
        byteRangeValid,
        keyUsageOk,
        selfSigned: dnDer(forge, cert.subject) === dnDer(forge, cert.issuer),
        trust,
        identityVerified,
        chain: chain.map(summary),
        coversWholeDocument: byteRangeValid && !changedAfterSigning,
        changedAfterSigning,
        laterChanges,
        certValidAtSigning,
        certCurrentlyValid: validAt(cert, now),
        valid,
        verdict,
      });
    } catch (e) {
      results.push(unreadable(String(e)));
    }
  }
  return results;
}
