// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import type { SignatureInfo, SignatureTrust } from '@casualoffice/pdf/verify';

const TRUST_LABEL: Record<SignatureTrust, string> = {
  trusted: 'Verified by a trusted authority',
  'self-signed': 'Not verified — self-signed certificate',
  'unknown-issuer': 'Not verified — issuer unknown',
  'untrusted-root': 'Not verified — authority not trusted here',
  'chain-invalid': 'Not verified — certificate chain broken',
};

/** One honest headline per signature (audit SEC-2/4): integrity and identity
 *  are separate — green needs BOTH an intact, whole-file signature AND an
 *  identity chained to a trusted authority (none is configured by default). */
function verdictCopy(s: SignatureInfo): { tone: 'ok' | 'warn' | 'bad'; headline: string; detail?: string } {
  switch (s.verdict) {
    case 'unreadable':
      return { tone: 'bad', headline: 'Signature present but could not be verified' };
    case 'invalid':
      return {
        tone: 'bad',
        headline: !s.byteRangeValid
          ? 'Signature invalid — the signed range does not match the file'
          : !s.digestValid
            ? 'Signature invalid — the content changed after signing'
            : !s.keyUsageOk
              ? 'Signature invalid — this certificate is not allowed to sign'
              : 'Signature invalid — it does not match the signer’s certificate',
      };
    case 'modified':
      return {
        tone: 'warn',
        headline: 'Document changed after signing',
        detail: 'The part that was signed is intact, but content was added to the file after this signature was applied.',
      };
    case 'trusted':
      return { tone: 'ok', headline: 'Signature valid — signed by a verified identity' };
    default: {
      const who = `“${s.signerName}”`;
      const why =
        s.trust === 'self-signed'
          ? `The certificate is self-signed: whoever signed made it themselves, so ${who} is just the name they entered.`
          : s.trust === 'unknown-issuer'
            ? `The certificate says it was issued by “${s.issuerName}”, but that authority’s certificate isn’t included and none is trusted here, so ${who} can’t be confirmed. Anyone can put any name in a certificate.`
            : s.trust === 'untrusted-root'
              ? `The certificate chain ends at “${s.chain[s.chain.length - 1]?.name ?? 'an unknown root'}”, which is not a trusted authority here.`
              : 'The certificate chain does not check out, so the name can’t be confirmed.';
      return { tone: 'warn', headline: 'Signature intact, but the signer’s identity is NOT verified', detail: why };
    }
  }
}
import { useModalDialog } from '@casualoffice/pdf';

/**
 * Signature details + verification dialog. Opened from the app-bar signature
 * badge. Runs the real cryptographic verifier (`@casualoffice/pdf/verify`) over
 * the current document bytes and shows, per signature: the verdict (digest +
 * signature both valid), signer/issuer/validity/time, and honest trust caveats
 * (self-signed identity, changes-after-signing).
 */
export function SignatureInfoDialog({
  getBytes,
  onClose,
}: {
  getBytes: () => Promise<Uint8Array | null | undefined>;
  onClose: () => void;
}) {
  const [state, setState] = useState<'loading' | 'done' | 'error'>('loading');
  const [sigs, setSigs] = useState<SignatureInfo[]>([]);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const bytes = await getBytes();
        if (!bytes) throw new Error('no-bytes');
        const { verifyPdfSignatures } = await import('@casualoffice/pdf/verify');
        const result = await verifyPdfSignatures(bytes);
        if (alive) { setSigs(result); setState('done'); }
      } catch {
        if (alive) setState('error');
      }
    })();
    return () => { alive = false; };
  }, [getBytes]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(dialogRef, { onClose, initialFocus: closeRef });

  const fmt = (iso: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '—' : d.toLocaleString();
  };

  return (
    <div className="dialog__scrim" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className="dialog dialog--form"
        role="dialog"
        aria-modal="true"
        aria-label="Signature details"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="signinfo__head">
          <h2 className="dialog__title" style={{ margin: 0 }}>Signature details</h2>
        </div>

        {state === 'loading' && <p className="dialog__body">Verifying signature…</p>}
        {state === 'error' && (
          <p className="dialog__body">Could not read the signature from this document.</p>
        )}
        {state === 'done' && sigs.length === 0 && (
          <p className="dialog__body">No cryptographic signature was found in this document.</p>
        )}

        {state === 'done' && sigs.map((s) => {
          const v = verdictCopy(s);
          return (
            <div className="signinfo__card" key={s.index} data-verdict={s.verdict}>
              <div className={`signinfo__verdict signinfo__verdict--${v.tone}`}>
                <span className="signinfo__verdict-dot" aria-hidden="true" />
                {v.headline}
              </div>
              {v.detail && <p className="signinfo__note">{v.detail}</p>}

              <dl className="signinfo__rows">
                <div><dt>Signed by</dt><dd>{s.signerName}{s.verdict !== 'trusted' && s.signerName !== '(unreadable)' ? ' (not verified)' : ''}</dd></div>
                <div><dt>Issued by</dt><dd>{s.issuerName || '—'}{s.trust === 'unknown-issuer' ? ' (claimed — not checked)' : ''}</dd></div>
                <div><dt>Signed at</dt><dd>{fmt(s.signedAt)}{s.signedAt ? ' (signer’s clock)' : ''}</dd></div>
                <div><dt>Algorithm</dt><dd>{s.digestAlgorithm || '—'}{s.weakDigest && s.digestAlgorithm ? ' — weak' : ''}</dd></div>
                <div><dt>Certificate</dt><dd>{fmt(s.certValidFrom)} → {fmt(s.certValidTo)}</dd></div>
                <div>
                  <dt>Integrity</dt>
                  <dd>
                    {!s.byteRangeValid
                      ? 'Signed range is malformed'
                      : !s.digestValid
                        ? 'Content digest MISMATCH'
                        : s.changedAfterSigning
                          ? 'Signed part intact — more was added after signing'
                          : 'Content digest matches; covers the whole file'}
                  </dd>
                </div>
                <div>
                  <dt>Signature</dt>
                  <dd>{s.signatureValid ? (s.keyUsageOk ? 'Cryptographically valid' : 'Valid, but the certificate may not sign') : 'Invalid'}</dd>
                </div>
                <div><dt>Identity</dt><dd>{TRUST_LABEL[s.trust]}</dd></div>
              </dl>

              {s.changedAfterSigning && s.laterChanges && (
                <p className="signinfo__note signinfo__note--warn">
                  After this signature, {s.laterChanges.objects || 'some'} object{s.laterChanges.objects === 1 ? ' was' : 's were'} added
                  {s.laterChanges.signatures ? ', including another signature' : ''}
                  {s.laterChanges.annotations ? ', touching comments or form fields' : ''}. What you see may differ from what was signed.
                </p>
              )}
              {s.weakDigest && s.digestAlgorithm && s.valid && (
                <p className="signinfo__note signinfo__note--warn">
                  Signed with {s.digestAlgorithm}, which is no longer considered secure.
                </p>
              )}
              {!s.certValidAtSigning && s.certValidTo && (
                <p className="signinfo__note signinfo__note--warn">
                  The signing certificate was not valid at the time it says it signed.
                </p>
              )}
            </div>
          );
        })}

        <div className="signinfo__actions">
          <button ref={closeRef} type="button" className="signdlg__btn signdlg__btn--primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
