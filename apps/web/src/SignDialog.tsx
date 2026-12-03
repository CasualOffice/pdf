// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useRef, useState } from 'react';
import { Guide, Icon, useModalDialog } from '@casualoffice/pdf';

const SIGNER_NAME_KEY = 'casualpdf.signerName';

export function SignDialog({
  onClose,
  onAddVisibleSignature,
  onSignDocument,
  onSignWithOwnCert,
  busy = false,
}: {
  onClose: () => void;
  onAddVisibleSignature: () => void;
  onSignDocument: (signerName: string) => void;
  onSignWithOwnCert: (p12: Uint8Array, passphrase: string) => void;
  busy?: boolean;
}) {
  const [useOwnCert, setUseOwnCert] = useState(false);
  const [p12File, setP12File] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState('');
  // The signer's identity (BUG-16): the name the user types, remembered on this
  // device — never the document title. Own-certificate signing uses the
  // certificate's own name instead.
  const [signerName, setSignerName] = useState(() => {
    try {
      return localStorage.getItem(SIGNER_NAME_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const nameOk = signerName.trim().length > 0;
  const certInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // Shared dialog behaviour: focus lands on the first control (the own-cert
  // checkbox) — never "Sign and download", so a stray Enter can't sign.
  useModalDialog(dialogRef, { onClose, busy });

  const continueToSignature = () => {
    onClose();
    onAddVisibleSignature();
  };
  // Do NOT close here — keep the dialog open so the "Signing…" busy state is
  // visible during the (lazy-loaded, ~85 KB) crypto + PKCS#7 work. The parent
  // closes the dialog when signing succeeds; on failure it stays open to retry.
  const signNow = () => {
    const name = signerName.trim();
    if (!name) return;
    try {
      localStorage.setItem(SIGNER_NAME_KEY, name);
    } catch {
      /* not remembered — still signs */
    }
    onSignDocument(name);
  };
  const signWithCert = async () => {
    if (!p12File) return;
    const bytes = new Uint8Array(await p12File.arrayBuffer());
    onSignWithOwnCert(bytes, passphrase);
  };

  return (
    <div className="dialog__scrim" role="presentation" onClick={() => !busy && onClose()}>
      <div
        ref={dialogRef}
        className="dialog dialog--form"
        role="dialog"
        aria-modal="true"
        aria-label="Sign document"
        aria-busy={busy || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="signdlg__head">
          <Icon name="sign" size={22} />
          <h2 className="dialog__title" style={{ margin: 0 }}>
            Sign document
          </h2>
        </div>
        <div style={{ textAlign: 'left' }}>
          <Guide
            id="certify"
            steps={['Choose your ID', 'Sign and download']}
            current={busy ? 1 : 0}
            illustration="signature"
            hint="Sign with an ID made on this device, or your own certificate. Anyone who changes the file later will see it as tampered."
          />
        </div>

        <label className="signdlg__owncert-toggle">
          <input
            type="checkbox"
            checked={useOwnCert}
            disabled={busy}
            onChange={(e) => setUseOwnCert(e.target.checked)}
          />
          <span>Use my own certificate (.p12 / .pfx)</span>
        </label>

        {!useOwnCert && (
          <label className="signdlg__owncert">
            <span>Your name (shown as the signer)</span>
            <input
              type="text"
              className="signdlg__owncert-pass"
              autoComplete="name"
              disabled={busy}
              value={signerName}
              aria-label="Your name"
              placeholder="e.g. Dana Smith"
              onChange={(e) => setSignerName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && nameOk && !busy) signNow(); }}
            />
            <span className="signdlg__owncert-hint">
              A digital ID is made on this device for this name. Others will see the signature as intact, but the name is
              not verified by any authority — use your own certificate for a verified identity.
            </span>
          </label>
        )}

        {useOwnCert && (
          <div className="signdlg__owncert">
            <input
              ref={certInputRef}
              type="file"
              accept=".p12,.pfx,application/x-pkcs12"
              disabled={busy}
              aria-label="Certificate file (.p12 or .pfx)"
              onChange={(e) => setP12File(e.target.files?.[0] ?? null)}
            />
            <input
              type="password"
              className="signdlg__owncert-pass"
              placeholder="Certificate passphrase"
              autoComplete="off"
              disabled={busy}
              value={passphrase}
              aria-label="Certificate passphrase"
              onChange={(e) => setPassphrase(e.target.value)}
            />
            <p className="signdlg__owncert-hint">
              Your certificate is used locally in the browser to sign this PDF — it is never uploaded.
            </p>
          </div>
        )}

        <div className="signdlg__actions">
          {useOwnCert ? (
            <button
              data-dialog-primary
              type="button"
              className="signdlg__btn signdlg__btn--primary"
              onClick={signWithCert}
              disabled={busy || !p12File}
              aria-live="polite"
            >
              {busy ? 'Signing…' : 'Sign with certificate'}
            </button>
          ) : (
            <button data-dialog-primary type="button" className="signdlg__btn signdlg__btn--primary" onClick={signNow} disabled={busy || !nameOk} aria-live="polite">
              {busy ? 'Signing…' : 'Sign and download'}
            </button>
          )}
          <button type="button" className="signdlg__btn" onClick={continueToSignature} disabled={busy}>
            Add visible signature
          </button>
          <button type="button" className="signdlg__btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
