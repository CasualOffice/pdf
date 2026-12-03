// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// The ONE component every consumer smoke app renders (Vite, Next.js, webpack 5),
// written against the PUBLISHED @casualoffice/pdf tarball, exactly as a third-party
// embedder would: the viewer + its stylesheet from the main entry, and two lazy
// subpaths (/sign + /verify) exercised end-to-end (sign the open PDF with a
// self-signed identity, then verify the signature cryptographically).
import { useState } from 'react';
import { CasualPdf } from '@casualoffice/pdf';
import '@casualoffice/pdf/style.css';

export default function Demo() {
  const [mode, setMode] = useState('view');
  const [result, setResult] = useState('');
  const [tools, setTools] = useState('');

  // Asset-resolution paths a host bundler must get right: the Rust-core WASM
  // (/restrict), a module Web Worker (/tools/compress) and a bundled font file.
  async function runTools() {
    try {
      const bytes = new Uint8Array(await (await fetch('/sample.pdf')).arrayBuffer());
      const [{ restrictPdf }, { compressPdfInWorker }, { fontOption }] = await Promise.all([
        import('@casualoffice/pdf/restrict'),
        import('@casualoffice/pdf/tools/compress'),
        import('@casualoffice/pdf/tools/bundled-fonts'),
      ]);
      const restricted = await restrictPdf(bytes, 'owner', { print: true, copy: false, modify: false, annotate: false });
      const encrypted = new TextDecoder('latin1').decode(restricted).includes('/Encrypt');
      const compressed = await compressPdfInWorker(bytes);
      const font = await fontOption('carlito');
      setTools(`wasm=${encrypted} worker=${compressed.originalSize === bytes.length} font=${(font.fontBytes?.length ?? 0) > 10000}`);
    } catch (e) {
      console.error(e);
      setTools(`error:${e && e.message ? e.message : String(e)}`);
    }
  }

  async function signAndVerify() {
    try {
      const bytes = new Uint8Array(await (await fetch('/sample.pdf')).arrayBuffer());
      const [{ signPdf }, { verifyPdfSignatures }] = await Promise.all([
        import('@casualoffice/pdf/sign'),
        import('@casualoffice/pdf/verify'),
      ]);
      const signed = await signPdf({ pdf: bytes, signerName: 'Smoke Test' });
      const [sig] = await verifyPdfSignatures(signed);
      setResult(sig && sig.digestValid && sig.signatureValid ? `valid:${sig.signerName}` : `invalid:${JSON.stringify(sig)}`);
    } catch (e) {
      console.error(e);
      setResult(`error:${e && e.message ? e.message : String(e)}`);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <div style={{ padding: 8, display: 'flex', gap: 8 }}>
        <button id="sign-verify" onClick={signAndVerify}>Sign + verify</button>
        <output id="verify-result">{result}</output>
        <button id="run-tools" onClick={runTools}>Tools</button>
        <output id="tools-result">{tools}</output>
      </div>
      <CasualPdf src="/sample.pdf" mode={mode} onModeChange={setMode} style={{ flex: 1, minHeight: 0 }} />
    </div>
  );
}
