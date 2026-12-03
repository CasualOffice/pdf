// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useId, useRef, useState } from 'react';
import { passwordStrength } from '@casualoffice/pdf/tools/password-strength'; // tiny + sync; the wasm loads on submit
import type { ToolDef, ToolPanelProps } from './types';
import './security-compare.css';

type Perm = 'print' | 'copy' | 'modify' | 'annotate';
const PERMS: { key: Perm; label: string }[] = [
  { key: 'print', label: 'Printing' },
  { key: 'copy', label: 'Copying text & images' },
  { key: 'modify', label: 'Editing content' },
  { key: 'annotate', label: 'Comments & form filling' },
];

const fmtSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** A password input with a show/hide toggle. */
export function PasswordField({ id, label, value, onChange, autoFocus, invalid, describedBy, autoComplete = 'new-password', disabled }: {
  id: string; label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean; invalid?: boolean; describedBy?: string; autoComplete?: string; disabled?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="tool-field">
      <label className="tool-field__label" htmlFor={id}>{label}</label>
      <div className="tool-pw">
        <input
          id={id}
          className="tool-input"
          type={shown ? 'text' : 'password'}
          value={value}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          spellCheck={false}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" className="tool-pw__toggle" aria-pressed={shown} aria-label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`} onClick={() => setShown((s) => !s)} disabled={disabled}>
          {shown ? 'Hide' : 'Show'}
        </button>
      </div>
    </div>
  );
}

function ProtectPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const uid = useId();
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [restrict, setRestrict] = useState(false);
  const [owner, setOwner] = useState('');
  const [allow, setAllow] = useState<Record<Perm, boolean>>({ print: true, copy: false, modify: false, annotate: false });
  const [state, setState] = useState<'idle' | 'working' | 'done'>('idle');
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ bytes: Uint8Array; name: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const strength = passwordStrength(pw);
  const mismatch = confirm.length > 0 && confirm !== pw;
  const ownerSame = restrict && owner.length > 0 && owner === pw;
  const problem =
    !pw ? 'Enter a password.'
      : confirm !== pw ? (confirm ? 'The passwords don’t match.' : 'Type the password again to confirm it.')
        : restrict && !owner ? 'Enter a permissions password, or turn off restrictions.'
          : ownerSame ? 'Use a different permissions password — otherwise anyone who can open the file can change the restrictions.'
            : '';
  const name = `${ctx.baseName}-protected.pdf`;

  const run = async () => {
    if (problem || state === 'working') return;
    setError('');
    setState('working');
    setBusy(true);
    try {
      const bytes = await ctx.getBytes();
      if (signal.aborted) return;
      const { protectPdf } = await import('@casualoffice/pdf/tools/security');
      const out = await protectPdf(bytes, {
        openPassword: pw,
        ownerPassword: restrict ? owner : '',
        allow: restrict ? allow : undefined,
      });
      if (signal.aborted || !mounted.current) return;
      ctx.download(out, name);
      setResult({ bytes: out, name });
      setState('done');
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof Error && e.name === 'SecurityError' ? e.message : 'Couldn’t protect this PDF. Try again — if it keeps failing, the file may be damaged.');
      setState('idle');
    } finally {
      setBusy(false);
    }
  };

  if (state === 'done' && result) {
    return (
      <div className="tool-panel">
        <div className="tool-result" role="status">
          <strong>Protected copy downloaded</strong> — {result.name} ({fmtSize(result.bytes.byteLength)}).
          <p className="tool-note">It asks for the password before it opens. The document open here isn’t changed, so you can keep editing it.</p>
        </div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => ctx.download(result.bytes, result.name)}>Download again</button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={ctx.close}>Done</button>
        </div>
      </div>
    );
  }

  const busy = state === 'working';
  return (
    <form className="tool-panel" onSubmit={(e) => { e.preventDefault(); void run(); }} aria-busy={busy || undefined}>
      <p className="tool-note">
        Anyone without the password won’t be able to open the file. <strong>We can’t recover a lost password</strong> — keep it somewhere safe.
        The file is encrypted with AES-256 on this device.
      </p>
      <PasswordField id={`${uid}-pw`} label="Password" value={pw} onChange={setPw} autoFocus describedBy={`${uid}-strength`} disabled={busy} />
      <div id={`${uid}-strength`} className="tool-meter" data-score={strength.score} aria-live="polite">
        <span className="tool-meter__bar" aria-hidden="true"><span style={{ width: `${strength.score * 25}%` }} /></span>
        {strength.label && <span className="tool-meter__label">{strength.label}{strength.tip ? ` · ${strength.tip}` : ''}</span>}
      </div>
      <PasswordField id={`${uid}-confirm`} label="Confirm password" value={confirm} onChange={setConfirm} invalid={mismatch} describedBy={mismatch ? `${uid}-problem` : undefined} disabled={busy} />

      <label className="tool-check">
        <input type="checkbox" checked={restrict} onChange={(e) => setRestrict(e.target.checked)} disabled={busy} />
        <span>Also restrict what people can do after opening it</span>
      </label>
      {restrict && (
        <fieldset className="tool-fieldset">
          <legend className="tool-field__label">Allow</legend>
          <div className="tool-checks">
            {PERMS.map(({ key, label }) => (
              <label key={key} className="tool-check">
                <input type="checkbox" checked={allow[key]} onChange={() => setAllow((a) => ({ ...a, [key]: !a[key] }))} disabled={busy} />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <PasswordField id={`${uid}-owner`} label="Permissions password (to change these later)" value={owner} onChange={setOwner} invalid={ownerSame} disabled={busy} />
          <p className="tool-note">Restrictions are honoured by compliant readers (Acrobat, Preview, Chrome); some tools ignore them.</p>
        </fieldset>
      )}

      {error && <div className="tool-error" role="alert">{error}</div>}
      {!error && problem && (pw || confirm) && <p id={`${uid}-problem`} className="tool-hint">{problem}</p>}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={ctx.close} disabled={busy}>Cancel</button>
        <button type="submit" className="signdlg__btn signdlg__btn--primary" disabled={!!problem || busy}>
          {busy ? 'Protecting…' : 'Protect & download'}
        </button>
      </div>
    </form>
  );
}

export const tool: ToolDef = {
  id: 'protect',
  title: 'Protect with password',
  description: 'Require a password to open the PDF (AES-256)',
  icon: 'lock',
  category: 'security',
  Panel: ProtectPanel,
  batch: {
    suffix: 'protected',
    defaults: { password: '', allowPrint: true, allowCopy: true, allowModify: true },
    fields: [
      { key: 'password', label: 'Open password', type: 'password', required: true, help: 'Every file gets this password (AES-256). It’s never saved with an Action.' },
      { key: 'allowPrint', label: 'Allow printing', type: 'checkbox' },
      { key: 'allowCopy', label: 'Allow copying text', type: 'checkbox' },
      { key: 'allowModify', label: 'Allow editing and comments', type: 'checkbox' },
    ],
    summary: () => 'AES-256 password',
    validate: (o) => (!o.password ? 'Enter a password for Protect.' : String(o.password).length < 4 ? 'Use a password of at least 4 characters.' : null),
  },
};
