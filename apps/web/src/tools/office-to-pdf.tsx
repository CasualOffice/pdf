// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/** Word / Excel / PowerPoint (and ODF, RTF, TXT, CSV, HTML, Markdown, web page) → PDF. */
import { useRef, useState } from 'react';
import type { ToolDef, ToolPanelProps } from './types';
import { useToolRun, CancellableProgress, formatBytes } from './run-ui';
import { useBackends, WhereItRuns, EnableConversion, ServiceSettings, Checking, phaseLabel, convertErrorMessage } from './convert-ui';

const ACCEPT = '.docx,.doc,.odt,.rtf,.txt,.xlsx,.xls,.ods,.csv,.pptx,.ppt,.odp,.html,.htm,.md,.markdown';
const extOf = (n: string) => (/\.([a-z0-9]+)$/i.exec(n)?.[1] ?? '').toLowerCase();

interface Result { pdf: Uint8Array; fileName: string; from: string }

function OfficeToPdfPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const backends = useBackends();
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<'file' | 'url'>('file');
  const [url, setUrl] = useState('');
  const [opened, setOpened] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const run = useToolRun<Result>(signal, setBusy, 'The file couldn’t be converted.');

  const ext = file ? extOf(file.name) : '';
  const backend = source === 'url' ? backends.pick('url-to-pdf') : backends.pick('to-pdf', ext || undefined);
  const urlAvailable = !!backends.pick('url-to-pdf');

  const start = () => {
    if (!backend) return;
    void run.start('Sending to the converter…', async (sig, report) => {
      const o = { signal: sig, onPhase: (p: 'sending' | 'converting' | 'receiving') => report({ label: phaseLabel(p) }) };
      try {
        if (source === 'url') {
          const pdf = await backend.urlToPdf(url.trim(), o);
          const host = (() => { try { return new URL(url.trim()).hostname; } catch { return 'page'; } })();
          return { pdf, fileName: `${host}.pdf`, from: url.trim() };
        }
        const bytes = new Uint8Array(await file!.arrayBuffer());
        const pdf = await backend.toPdf({ name: file!.name, bytes }, o);
        return { pdf, fileName: file!.name.replace(/\.[^.]+$/, '') + '.pdf', from: file!.name };
      } catch (e) {
        if ((e as { code?: string })?.code === 'cancelled') throw new DOMException('cancelled', 'AbortError');
        throw new Error(convertErrorMessage(e));
      }
    });
  };

  if (backends.loading) return <div className="tool-panel"><Checking /></div>;
  if (!backends.desktop && !backends.service) return <div className="tool-panel"><EnableConversion backends={backends} what="Converting to PDF" /></div>;

  if (run.phase === 'done' && run.result) {
    const r = run.result;
    return (
      <div className="tool-panel">
        <div className="tool-result" role="status" data-testid="convert-result">
          <strong>Converted.</strong> {r.from} → {r.fileName} ({formatBytes(r.pdf.length)}).
          {opened && <div>It’s open in the editor now.</div>}
        </div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => { run.reset(); setFile(null); setOpened(false); }}>Convert another</button>
          <button type="button" className="signdlg__btn" disabled={opened} onClick={() => { ctx.replaceDocument(r.pdf); setOpened(true); }}>
            {opened ? 'Opened in editor' : 'Open in editor'}
          </button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => ctx.download(r.pdf, r.fileName)}>Download {r.fileName}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="tool-panel">
      {backend ? <WhereItRuns backend={backend} /> : (
        <p className="cv-where" role="alert">
          {source === 'url' ? 'Web pages can only be converted by a conversion server.' : `“.${ext}” files can’t be converted by ${(backends.desktop ?? backends.service)!.label}.`}
        </p>
      )}
      {urlAvailable && (
        <div className="cv-tabs" role="radiogroup" aria-label="Convert from">
          <label><input type="radio" name="cv-src" checked={source === 'file'} onChange={() => setSource('file')} /> A file</label>
          <label><input type="radio" name="cv-src" checked={source === 'url'} onChange={() => setSource('url')} /> A web page</label>
        </div>
      )}
      {source === 'file' ? (
        <div className="cv-pick">
          <input ref={inputRef} type="file" accept={ACCEPT} className="sr-only" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} aria-label="Choose a document" data-testid="convert-file"
            onChange={(e) => { setFile(e.target.files?.[0] ?? null); run.setError(null); e.target.value = ''; }} />
          <button type="button" className="signdlg__btn" onClick={() => inputRef.current?.click()} autoFocus>{file ? 'Choose another file…' : 'Choose a file…'}</button>
          <span>{file ? `${file.name} · ${formatBytes(file.size)}` : 'Word, Excel, PowerPoint, OpenDocument, RTF, text, CSV, HTML or Markdown'}</span>
        </div>
      ) : (
        <label className="cv-field">Web page address
          <input type="url" inputMode="url" placeholder="https://example.com/article" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
      )}
      {run.error && <div className="tool-error" role="alert">{run.error}</div>}
      {run.phase === 'working' && run.progress ? (
        <CancellableProgress progress={run.progress} onCancel={run.cancel} />
      ) : (
        <div className="tool-actions">
          {backends.service && <ServiceSettings compact onSaved={backends.reload} />}
          <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!backend || (source === 'file' ? !file : !/^https?:\/\/./i.test(url.trim()))} onClick={start}>
            Convert to PDF
          </button>
        </div>
      )}
    </div>
  );
}

export const tool: ToolDef = {
  id: 'office-to-pdf',
  title: 'Word/Excel/PowerPoint to PDF',
  description: 'Turn Office, OpenDocument, text, HTML or Markdown files — or a web page — into a PDF',
  icon: 'convert',
  category: 'convert',
  noDocument: true,
  runsOn: 'converter',
  Panel: OfficeToPdfPanel,
};
