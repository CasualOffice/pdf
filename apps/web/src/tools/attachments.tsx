// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import type { AttachmentInfo, NewAttachment } from '@casualoffice/pdf/tools/attachments';
import type { ToolDef, ToolPanelProps } from './types';
import { EmptyState } from '@casualoffice/pdf';
import { ErrorBox, ResultBox, plainError, useDocumentBytes } from './pageedit-ui';
import { CancellableProgress, formatBytes, plural, useToolRun } from './run-ui';

/**
 * Attachments — files embedded in the PDF. List them, save one to the device,
 * add new ones, delete. Adds/deletes are staged and applied in one save
 * (Replace in editor / Download), so nothing changes until the user confirms.
 */

type Engine = typeof import('@casualoffice/pdf/tools/attachments');
const MAX_ADD = 100 * 1024 * 1024;

function AttachmentsPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [list, setList] = useState<AttachmentInfo[] | null>(null);
  const [pendingAdd, setPendingAdd] = useState<NewAttachment[]>([]);
  const [pendingRemove, setPendingRemove] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const run = useToolRun<{ bytes: Uint8Array; added: string[]; removed: number }>(signal, setBusy, 'The attachments couldn’t be saved.');

  useEffect(() => {
    if (!bytes) return;
    let alive = true;
    (async () => {
      const e = await import('@casualoffice/pdf/tools/attachments');
      const l = await e.listAttachments(bytes);
      if (alive) { setEngine(e); setList(l); }
    })().catch((e) => alive && setError(plainError(e, 'The attachments couldn’t be read.')));
    return () => { alive = false; };
  }, [bytes]);

  const save = async (a: AttachmentInfo) => {
    if (!bytes || !engine) return;
    setError(null);
    try {
      const r = await engine.extractAttachment(bytes, a.key);
      ctx.download(new Blob([r.bytes.slice().buffer as ArrayBuffer], { type: r.mimeType || 'application/octet-stream' }), r.name.replace(/[\\/:*?"<>|]+/g, '_'));
      setNote(`Saved “${r.name}” (${formatBytes(r.bytes.length)}) to your device.`);
    } catch (e) {
      setError(plainError(e, 'That attachment couldn’t be saved.'));
    }
  };

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setError(null);
    const next: NewAttachment[] = [];
    for (const f of Array.from(files)) {
      if (f.size === 0) { setError(`“${f.name}” is empty, so it wasn’t added.`); continue; }
      if (f.size > MAX_ADD) { setError(`“${f.name}” is larger than 100 MB, which is too big to attach here.`); continue; }
      next.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), mimeType: f.type || undefined, modified: new Date(f.lastModified || Date.now()) });
    }
    setPendingAdd((p) => [...p, ...next]);
  };

  const apply = () => {
    if (!bytes || !engine) return;
    const change = { add: pendingAdd, remove: [...pendingRemove] };
    void run.start('Saving attachments…', () => engine.updateAttachments(bytes, change));
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;
  if (run.phase === 'done' && run.result) {
    const r = run.result;
    const parts = [r.added.length ? `added ${plural(r.added.length, 'file')}` : '', r.removed ? `removed ${plural(r.removed, 'file')}` : ''].filter(Boolean).join(' and ');
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={r.bytes} fileName={`${ctx.baseName}.pdf`} onReset={() => { run.reset(); }}>
          <span data-testid="attach-result">Attachments updated: {parts}.</span>
          {r.removed > 0 && <span className="pe-hint">Removed files are gone from the saved PDF, not just hidden.</span>}
        </ResultBox>
      </div>
    );
  }

  const docLevel = (list ?? []).filter((a) => a.page == null);
  const pageLevel = (list ?? []).filter((a) => a.page != null);
  const changes = pendingAdd.length + pendingRemove.size;
  const working = run.phase === 'working';
  return (
    <div className="tool-panel">
      {!list && !error && <p className="pe-muted">Reading attachments…</p>}
      {list && (
        <section aria-label="Attached files">
          {docLevel.length + pendingAdd.length === 0 && pageLevel.length === 0 && <EmptyState illustration="attachments" testId="attach-empty" title="This PDF has no attached files." hint="Click Add files… to attach a spreadsheet, image or any other file." />}
          {(docLevel.length > 0 || pendingAdd.length > 0) && (
            <ul className="attach-list" data-testid="attach-list">
              {docLevel.map((a) => {
                const gone = pendingRemove.has(a.key);
                return (
                  <li key={a.key} className={gone ? 'attach-list__item attach-list__item--gone' : 'attach-list__item'}>
                    <span className="attach-list__name">{a.name}</span>
                    <span className="pe-muted">{[a.size != null ? formatBytes(a.size) : null, a.description, gone ? 'will be removed' : null].filter(Boolean).join(' · ')}</span>
                    <span className="attach-list__actions">
                      {!gone && <button type="button" className="signdlg__btn" onClick={() => void save(a)} aria-label={`Save ${a.name} to your device`}>Save</button>}
                      <button
                        type="button"
                        className="signdlg__btn"
                        aria-label={gone ? `Keep ${a.name}` : `Delete ${a.name}`}
                        onClick={() => setPendingRemove((s) => { const n = new Set(s); if (n.has(a.key)) n.delete(a.key); else n.add(a.key); return n; })}
                        disabled={working}
                      >{gone ? 'Keep' : 'Delete'}</button>
                    </span>
                  </li>
                );
              })}
              {pendingAdd.map((a, i) => (
                <li key={`new-${i}`} className="attach-list__item attach-list__item--new">
                  <span className="attach-list__name">{a.name}</span>
                  <span className="pe-muted">{formatBytes(a.bytes.length)} · will be added</span>
                  <span className="attach-list__actions">
                    <button type="button" className="signdlg__btn" onClick={() => setPendingAdd((p) => p.filter((_, j) => j !== i))} aria-label={`Don’t add ${a.name}`} disabled={working}>Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {pageLevel.length > 0 && (
            <>
              <h3 className="pe-legend" style={{ marginTop: '0.75rem' }}>Attached to pages</h3>
              <ul className="attach-list">
                {pageLevel.map((a) => (
                  <li key={a.key} className="attach-list__item">
                    <span className="attach-list__name">{a.name}</span>
                    <span className="pe-muted">Page {a.page}{a.size != null ? ` · ${formatBytes(a.size)}` : ''} — delete it on the page in the editor</span>
                    <span className="attach-list__actions"><button type="button" className="signdlg__btn" onClick={() => void save(a)} aria-label={`Save ${a.name} to your device`}>Save</button></span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      <div className="pe-row">
        <button type="button" className="signdlg__btn" onClick={() => fileRef.current?.click()} disabled={!list || working}>Add files…</button>
        <input ref={fileRef} type="file" multiple hidden data-testid="attach-file" onChange={(e) => { void addFiles(e.target.files); e.target.value = ''; }} />
      </div>
      {note && <p className="pe-muted" role="status">{note}</p>}
      {error && <ErrorBox message={error} />}
      {run.error && <ErrorBox message={run.error} onRetry={apply} />}
      {run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn" onClick={() => ctx.close()} disabled={working}>Close</button>
        <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!changes || working} onClick={apply}>
          {changes ? `Apply ${plural(changes, 'change')}` : 'No changes'}
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'attachments',
  title: 'Attachments',
  description: 'See, save, add or delete files embedded in the PDF',
  icon: 'attach',
  category: 'edit',
  Panel: AttachmentsPanel,
};
