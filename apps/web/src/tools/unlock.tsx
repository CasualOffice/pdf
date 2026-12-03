// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useId, useRef, useState } from 'react';
import type { PdfSecurity } from '@casualoffice/pdf/tools/security';
import { PasswordField } from './protect';
import { toolSession } from './session';
import type { ToolDef, ToolPanelProps } from './types';

/** What we're unlocking: the open document, or a file picked here (which can be
 *  a locked PDF the editor can't open without its password). */
type Source = { kind: 'open' } | { kind: 'file'; name: string; base: string; bytes: Uint8Array };
type Phase = 'checking' | 'pick' | 'ready' | 'working' | 'done' | 'failed';

function UnlockPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const uid = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<Source>({ kind: 'open' });
  const [phase, setPhase] = useState<Phase>('checking');
  const [security, setSecurity] = useState<PdfSecurity>('none');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [wrong, setWrong] = useState(false);
  const [done, setDone] = useState<{ how: 'replace' | 'download'; bytes: Uint8Array; name: string } | null>(null);
  const bytesRef = useRef<Uint8Array | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const inspect = async (src: Source) => {
    setSource(src);
    setPhase('checking');
    setError('');
    setWrong(false);
    setPassword(src.kind === 'open' ? toolSession.openPassword : '');
    try {
      let bytes: Uint8Array;
      if (src.kind === 'file') bytes = src.bytes;
      else {
        try { bytes = await ctx.getBytes(); } catch { if (mounted.current) setPhase('pick'); return; } // no document open
      }
      const { pdfSecurity } = await import('@casualoffice/pdf/tools/security');
      const s = await pdfSecurity(bytes);
      if (!mounted.current || signal.aborted) return;
      bytesRef.current = bytes;
      setSecurity(s);
      setPhase('ready');
    } catch {
      if (!mounted.current) return;
      setError(src.kind === 'file' ? `“${src.name}” couldn’t be read as a PDF. It may be damaged.` : 'Couldn’t read this PDF’s security settings.');
      setPhase('failed');
    }
  };
  useEffect(() => { void inspect({ kind: 'open' }); /* once on open */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      void inspect({ kind: 'file', name: f.name, base: f.name.replace(/\.pdf$/i, ''), bytes });
    } catch {
      setError(`Couldn’t read “${f.name}”.`);
      setPhase('failed');
    }
  };
  const base = source.kind === 'file' ? source.base : ctx.baseName;
  const outName = `${base}-unlocked.pdf`;

  const run = async (how: 'replace' | 'download') => {
    const bytes = bytesRef.current;
    if (!bytes || phase === 'working') return;
    if (security === 'password' && !password) { setError('Enter the PDF’s password.'); return; }
    setError('');
    setWrong(false);
    setPhase('working');
    setBusy(true);
    try {
      const { unlockPdf } = await import('@casualoffice/pdf/tools/security');
      // The open document may already be decrypted (PDFium exports it without its
      // password once it's been opened) — then there's nothing left to remove.
      const out = security === 'none' ? bytes : await unlockPdf(bytes, security === 'password' ? password : '');
      if (signal.aborted || !mounted.current) return;
      if (how === 'download') ctx.download(out, outName);
      else ctx.replaceDocument(out);
      if (source.kind === 'open') toolSession.openPassword = '';
      setDone({ how, bytes: out, name: outName });
      setPhase('done');
    } catch (e) {
      if (!mounted.current) return;
      const code = (e as { code?: string }).code;
      setWrong(code === 'WRONG_PASSWORD');
      setError(e instanceof Error && e.name === 'SecurityError' ? e.message : 'Couldn’t unlock this PDF. Try again — if it keeps failing, the file may be damaged.');
      setPhase('ready');
    } finally {
      setBusy(false);
    }
  };

  const picker = (
    <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden aria-label="PDF to unlock" onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ''; }} />
  );
  const otherFile = (
    <button type="button" className="signdlg__btn" onClick={() => fileRef.current?.click()}>{source.kind === 'file' ? 'Choose another file…' : 'Unlock a different file…'}</button>
  );

  if (phase === 'checking') {
    return <div className="tool-panel"><p className="tool-note" role="status">Checking this PDF’s security…</p></div>;
  }
  if (phase === 'pick') {
    return (
      <div className="tool-panel">
        <p className="tool-note">Choose a password-protected or restricted PDF. You’ll need its password if it asks for one to open.</p>
        {picker}
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={ctx.close}>Cancel</button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => fileRef.current?.click()}>Choose PDF…</button>
        </div>
      </div>
    );
  }
  if (phase === 'failed') {
    return (
      <div className="tool-panel">
        <div className="tool-error" role="alert">{error}</div>
        {picker}
        <div className="tool-actions">
          {otherFile}
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => void inspect(source)}>Try again</button>
        </div>
      </div>
    );
  }
  if (phase === 'done' && done) {
    return (
      <div className="tool-panel">
        <div className="tool-result" role="status">
          {done.how === 'replace'
            ? <><strong>Password and restrictions removed.</strong> The document open here is now unlocked.</>
            : <><strong>Unlocked copy downloaded</strong> — {done.name}. It opens without a password.</>}
        </div>
        <div className="tool-actions">
          {done.how === 'replace' && (
            <button type="button" className="signdlg__btn" onClick={() => ctx.download(done.bytes, done.name)}>Download</button>
          )}
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={ctx.close}>Done</button>
        </div>
      </div>
    );
  }

  const fileLabel = source.kind === 'file' ? `“${source.name}”` : 'This PDF';
  if (security === 'none') {
    const openedWithPw = source.kind === 'open' && !!toolSession.openPassword;
    return (
      <div className="tool-panel">
        {openedWithPw ? (
          <p className="tool-note" role="status">
            <strong>The copy open here is already unlocked</strong> — you entered its password when you opened it. Download it to keep
            a copy that opens without the password.
          </p>
        ) : (
          <div className="tool-result" role="status"><strong>Nothing to unlock.</strong> {fileLabel} has no password and no restrictions.</div>
        )}
        {picker}
        <div className="tool-actions">
          {otherFile}
          {openedWithPw
            ? <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => void run('download')}>Download unlocked copy</button>
            : <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={ctx.close}>Done</button>}
        </div>
      </div>
    );
  }

  const busy = phase === 'working';
  // A picked file isn't the open document → download only.
  const primary: 'replace' | 'download' = source.kind === 'open' ? 'replace' : 'download';
  return (
    <form className="tool-panel" aria-busy={busy || undefined} onSubmit={(e) => { e.preventDefault(); void run(primary); }}>
      {security === 'restricted' ? (
        <p className="tool-note">
          {fileLabel} opens without a password but restricts what you can do (like printing or copying). Removing the restrictions
          doesn’t need the permissions password.
        </p>
      ) : (
        <>
          <p className="tool-note">
            {source.kind === 'open' && toolSession.openPassword && password === toolSession.openPassword
              ? 'This PDF needs a password to open. We’ll use the one you entered when you opened it.'
              : `${fileLabel} needs a password to open. Enter it to remove the protection — the open password or the permissions password both work.`}
          </p>
          <PasswordField id={`${uid}-pw`} label="Password" value={password} onChange={(v) => { setPassword(v); setWrong(false); }} autoFocus={!password} invalid={wrong} autoComplete="current-password" disabled={busy} />
        </>
      )}
      <p className="tool-hint">Only remove protection from files you have the right to change.</p>
      {error && <div className="tool-error" role="alert">{error}</div>}
      {picker}
      <div className="tool-actions">
        {source.kind === 'open' ? (
          <button type="button" className="signdlg__btn" onClick={() => void run('download')} disabled={busy}>Download unlocked copy</button>
        ) : otherFile}
        <button type="submit" className="signdlg__btn signdlg__btn--primary" disabled={busy || (security === 'password' && !password)}>
          {busy ? 'Unlocking…' : primary === 'download' ? 'Unlock & download' : security === 'restricted' ? 'Remove restrictions' : 'Remove password'}
        </button>
      </div>
    </form>
  );
}

export const tool: ToolDef = {
  id: 'unlock',
  title: 'Unlock PDF',
  description: 'Remove a password or printing/copying restrictions',
  icon: 'unlock',
  category: 'security',
  noDocument: true,
  Panel: UnlockPanel,
  batch: {
    suffix: 'unlocked',
    defaults: { password: '' },
    fields: [{ key: 'password', label: 'Password (if the files share one)', type: 'password', help: 'Files with only printing/copying restrictions need no password. A password typed next to a file wins.' }],
    summary: () => 'Remove passwords and restrictions',
  },
};
