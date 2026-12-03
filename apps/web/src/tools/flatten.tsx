// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import type { FlattenReport, FlattenResult } from '@casualoffice/pdf/tools/flatten';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, Progress, ResultBox, SignatureNote, plainError, useDocumentBytes } from './pageedit-ui';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function FlattenPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [report, setReport] = useState<FlattenReport | null>(null);
  const [forms, setForms] = useState(true);
  const [annots, setAnnots] = useState(true);
  const [phase, setPhase] = useState<'idle' | 'working' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FlattenResult | null>(null);

  useEffect(() => {
    if (!bytes) return;
    let alive = true;
    import('@casualoffice/pdf/tools/flatten')
      .then(({ inspectFlatten }) => inspectFlatten(bytes))
      .then((r) => {
        if (!alive) return;
        setReport(r);
        setForms(r.fields > 0);
        setAnnots(r.annotations > 0);
      })
      .catch((e) => alive && setError(plainError(e, 'This PDF couldn’t be read.')));
    return () => { alive = false; };
  }, [bytes]);

  const run = async () => {
    if (!bytes) return;
    setError(null);
    setPhase('working');
    setBusy(true);
    try {
      const { flattenPdf } = await import('@casualoffice/pdf/tools/flatten');
      const r = await flattenPdf(bytes, { forms, annotations: annots });
      if (signal.aborted) return;
      setResult(r);
      setPhase('done');
    } catch (e) {
      if (signal.aborted) return;
      setError(plainError(e, 'The document couldn’t be flattened.'));
      setPhase('idle');
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;

  if (phase === 'done' && result) {
    const parts = [result.fields ? plural(result.fields, 'form field') : '', result.annotations ? plural(result.annotations, 'annotation') : ''].filter(Boolean);
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={result.bytes} fileName={`${ctx.baseName}-flattened.pdf`} onReset={() => { setPhase('idle'); setResult(null); }}>
          {parts.length ? <>Flattened {parts.join(' and ')} into the page.</> : <>Nothing needed flattening.</>}
          {' '}Links still work.
          {result.kept > 0 && <> {plural(result.kept, 'annotation')} without a saved appearance {result.kept === 1 ? 'was' : 'were'} left as {result.kept === 1 ? 'it is' : 'they are'}.</>}
          {' '}If you replace the open document, Undo still brings the editable version back during this session.
        </ResultBox>
      </div>
    );
  }

  const nothing = report && report.fields === 0 && report.annotations === 0;
  return (
    <div className="tool-panel">
      {!report && !error && <Progress label="Checking the document…" />}
      {report && (
        <p className="pe-summary" data-testid="flatten-found">
          Found {plural(report.fields, 'form field')} and {plural(report.annotations, 'annotation')}
          {report.noAppearance > 0 && <> ({report.noAppearance} more can’t be flattened because they have no saved appearance)</>}.
        </p>
      )}
      {report && !nothing && (
        <fieldset className="pe-fieldset" disabled={phase === 'working'}>
          <legend className="pe-legend">Flatten</legend>
          <label className="pe-check">
            <input type="checkbox" checked={forms} disabled={!report.fields} onChange={(e) => setForms(e.target.checked)} />
            Form fields <span className="pe-muted">— typed values become part of the page</span>
          </label>
          <label className="pe-check">
            <input type="checkbox" checked={annots} disabled={!report.annotations} onChange={(e) => setAnnots(e.target.checked)} />
            Annotations <span className="pe-muted">— highlights, notes, drawings and stamps (links are kept)</span>
          </label>
        </fieldset>
      )}
      {nothing && <p className="pe-muted">There are no form fields or annotations to flatten in this document.</p>}
      {report && !nothing && (
        <p className="pe-warn" role="note">
          Flattening is permanent in the saved file: these items can no longer be edited, moved or removed. (Undo still works while this document stays open.)
        </p>
      )}
      <SignatureNote count={report?.signatures ?? 0} />
      {error && <ErrorBox message={error} onRetry={report ? run : undefined} />}
      {phase === 'working' && <Progress label="Flattening…" />}
      <div className="tool-actions">
        <button
          type="button"
          className="signdlg__btn signdlg__btn--primary"
          disabled={!report || !!nothing || phase === 'working' || (!forms && !annots)}
          onClick={run}
        >
          Flatten
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'flatten',
  title: 'Flatten',
  description: 'Lock form fields and annotations into the page',
  icon: 'stamp',
  category: 'edit',
  Panel: FlattenPanel,
  batch: {
    suffix: 'flattened',
    defaults: { forms: true, annotations: true },
    fields: [
      { key: 'forms', label: 'Flatten form fields', type: 'checkbox' },
      { key: 'annotations', label: 'Flatten comments and drawings', type: 'checkbox' },
    ],
    summary: (o) => [o.forms && 'forms', o.annotations && 'annotations'].filter(Boolean).join(' + ') || 'nothing selected',
    validate: (o) => (!o.forms && !o.annotations ? 'Choose forms, annotations or both.' : null),
  },
};
