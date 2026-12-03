// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import type { CleanResult, DocProperties, HiddenData, HiddenKind } from '@casualoffice/pdf/tools/sanitize';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, Progress, ResultBox, SignatureNote, plainError, useDocumentBytes } from './pageedit-ui';
import { countSignatures, loadPdf } from '@casualoffice/pdf/tools/pageedit-util';

const ITEMS: { id: HiddenKind; label: string; hint: string; defaultOn: boolean }[] = [
  { id: 'metadata', label: 'Metadata', hint: 'Producer, creator app, dates and XMP. The four properties above are kept as you set them.', defaultOn: true },
  { id: 'javascript', label: 'JavaScript & auto-run actions', hint: 'Scripts that run when the file opens or when you click.', defaultOn: true },
  { id: 'embeddedFiles', label: 'Attached files', hint: 'Files embedded inside the PDF.', defaultOn: true },
  { id: 'thumbnails', label: 'Page thumbnails', hint: 'Stored preview images (readers rebuild them).', defaultOn: true },
  { id: 'comments', label: 'Comments & markup', hint: 'Notes, highlights, drawings and stamps. Links and form fields are kept.', defaultOn: false },
];

const FIELDS: { id: keyof DocProperties; label: string; hint?: string }[] = [
  { id: 'title', label: 'Title' },
  { id: 'author', label: 'Author' },
  { id: 'subject', label: 'Subject' },
  { id: 'keywords', label: 'Keywords', hint: 'Separate with commas' },
];

function PropertiesPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [orig, setOrig] = useState<DocProperties | null>(null);
  const [props, setProps] = useState<DocProperties>({ title: '', author: '', subject: '', keywords: '' });
  const [found, setFound] = useState<HiddenData | null>(null);
  const [remove, setRemove] = useState<Partial<Record<HiddenKind, boolean>>>({});
  const [signatures, setSignatures] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'working' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CleanResult | null>(null);

  useEffect(() => {
    if (!bytes) return;
    let alive = true;
    (async () => {
      const { inspectDocument } = await import('@casualoffice/pdf/tools/sanitize');
      const r = await inspectDocument(bytes);
      const sig = await countSignatures(await loadPdf(bytes));
      if (!alive) return;
      setOrig(r.properties);
      setProps(r.properties);
      setFound(r.hidden);
      setSignatures(sig);
      setRemove(Object.fromEntries(ITEMS.map((i) => [i.id, i.defaultOn && r.hidden[i.id] > 0])));
    })().catch((e) => alive && setError(plainError(e, 'This PDF couldn’t be read.')));
    return () => { alive = false; };
  }, [bytes]);

  const propsChanged = !!orig && FIELDS.some((f) => props[f.id].trim() !== orig[f.id].trim());
  const anyRemove = ITEMS.some((i) => remove[i.id] && (found?.[i.id] ?? 0) > 0);

  const run = async () => {
    if (!bytes) return;
    setError(null);
    setPhase('working');
    setBusy(true);
    try {
      const { cleanDocument } = await import('@casualoffice/pdf/tools/sanitize');
      const r = await cleanDocument(bytes, { properties: props, remove });
      if (signal.aborted) return;
      setResult(r);
      setPhase('done');
    } catch (e) {
      if (signal.aborted) return;
      setError(plainError(e, 'The document couldn’t be updated.'));
      setPhase('idle');
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;

  if (phase === 'done' && result) {
    const lines = ITEMS.filter((i) => result.removed[i.id] > 0).map((i) => `${i.label} (${result.removed[i.id]})`);
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={result.bytes} fileName={`${ctx.baseName}-cleaned.pdf`} onReset={() => { setPhase('idle'); setResult(null); }}>
          {result.propertiesChanged && <p className="pe-p">Document properties updated.</p>}
          {lines.length > 0 ? (
            <>
              <p className="pe-p">Removed from the file:</p>
              <ul className="pe-list">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
            </>
          ) : !result.propertiesChanged && <p className="pe-p">No changes were needed.</p>}
        </ResultBox>
      </div>
    );
  }

  return (
    <div className="tool-panel">
      {!found && !error && <Progress label="Checking the document…" />}
      {found && (
        <>
          <fieldset className="pe-fieldset" disabled={phase === 'working'}>
            <legend className="pe-legend">Properties</legend>
            <div className="pe-grid2">
              {FIELDS.map((f) => (
                <label key={f.id} className="pe-field">
                  <span className="pe-label">{f.label}</span>
                  <input
                    className="pe-input"
                    value={props[f.id]}
                    placeholder={f.hint}
                    onChange={(e) => setProps((p) => ({ ...p, [f.id]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="pe-fieldset" disabled={phase === 'working'}>
            <legend className="pe-legend">Remove hidden data</legend>
            <p className="pe-muted" data-testid="hidden-summary">
              {ITEMS.some((i) => found[i.id] > 0)
                ? `Found: ${ITEMS.filter((i) => found[i.id] > 0).map((i) => `${i.label.toLowerCase()} (${found[i.id]})`).join(', ')}.`
                : 'No hidden data found in this document.'}
            </p>
            {ITEMS.map((i) => (
              <label key={i.id} className="pe-check">
                <input
                  type="checkbox"
                  checked={!!remove[i.id] && found[i.id] > 0}
                  disabled={found[i.id] === 0}
                  onChange={(e) => setRemove((r) => ({ ...r, [i.id]: e.target.checked }))}
                />
                <span>
                  {i.label} <span className="pe-muted">{found[i.id] ? `(${found[i.id]} found)` : '(none found)'}</span>
                  <span className="pe-hint">{i.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </>
      )}
      <SignatureNote count={signatures} />
      {error && <ErrorBox message={error} onRetry={found ? run : undefined} />}
      {phase === 'working' && <Progress label="Saving…" />}
      <div className="tool-actions">
        <button
          type="button"
          className="signdlg__btn signdlg__btn--primary"
          disabled={!found || phase === 'working' || (!propsChanged && !anyRemove)}
          onClick={run}
        >
          {anyRemove ? 'Remove & save' : 'Save properties'}
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'properties',
  title: 'Properties & clean-up',
  description: 'Edit title and author; remove metadata, scripts and attachments',
  icon: 'properties',
  category: 'security',
  Panel: PropertiesPanel,
  batch: {
    suffix: 'clean',
    defaults: { metadata: true, javascript: true, thumbnails: true, embeddedFiles: false, comments: false },
    fields: [
      { key: 'metadata', label: 'Remove metadata (author, software, dates)', type: 'checkbox' },
      { key: 'javascript', label: 'Remove scripts', type: 'checkbox' },
      { key: 'thumbnails', label: 'Remove embedded thumbnails', type: 'checkbox' },
      { key: 'embeddedFiles', label: 'Remove attached files', type: 'checkbox' },
      { key: 'comments', label: 'Remove comments', type: 'checkbox' },
    ],
    summary: (o) => `${['metadata', 'javascript', 'thumbnails', 'embeddedFiles', 'comments'].filter((k) => o[k]).length} kinds of hidden data`,
  },
};
