// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/** PDF → PDF/A-1b / 2b / 3b (LibreOffice via the desktop app or Gotenberg on the server). */
import { useState } from 'react';
import type { PdfaLevel, ValidationReport } from '@casualoffice/pdf/convert';
import type { ToolDef, ToolPanelProps } from './types';
import { useToolRun, CancellableProgress, formatBytes } from './run-ui';
import { useBackends, WhereItRuns, EnableConversion, ServiceSettings, Checking, phaseLabel, convertErrorMessage } from './convert-ui';
import { ValidationReportView } from './validate-pdf';

const LEVELS: { id: PdfaLevel; title: string; hint: string; badge?: string }[] = [
  { id: '2b', title: 'PDF/A-2b', hint: 'Best for most archives; allows transparency and layers', badge: 'Recommended' },
  { id: '1b', title: 'PDF/A-1b', hint: 'Oldest, strictest level; for systems that require it' },
  { id: '3b', title: 'PDF/A-3b', hint: 'Like 2b, and may carry attached files' },
];

interface Result { pdf: Uint8Array; level: PdfaLevel }

function PdfaPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const backends = useBackends();
  const [level, setLevel] = useState<PdfaLevel>('2b');
  const [replaced, setReplaced] = useState(false);
  const run = useToolRun<Result>(signal, setBusy, 'The document couldn’t be converted to PDF/A.');
  const check = useToolRun<ValidationReport>(signal, setBusy, 'The document couldn’t be validated.');
  const backend = backends.pick('pdfa', level);
  const validator = backends.pick('validate', level);

  const start = () => {
    if (!backend) return;
    setReplaced(false);
    void run.start('Preparing the document…', async (sig, report) => {
      const pdf = await ctx.getBytes();
      try {
        return { pdf: await backend.toPdfA(pdf, level, { signal: sig, onPhase: (p) => report({ label: phaseLabel(p) }) }), level };
      } catch (e) {
        if ((e as { code?: string })?.code === 'cancelled') throw new DOMException('cancelled', 'AbortError');
        throw new Error(convertErrorMessage(e));
      }
    });
  };

  const validate = (pdf: Uint8Array, l: PdfaLevel) => {
    if (!validator) return;
    void check.start('Validating…', async (sig) => {
      try {
        const raw = await validator.validate(pdf, l, { signal: sig });
        return (await import('@casualoffice/pdf/convert')).normalizeVeraPdf(raw);
      } catch (e) {
        if ((e as { code?: string })?.code === 'cancelled') throw new DOMException('cancelled', 'AbortError');
        throw new Error(convertErrorMessage(e));
      }
    });
  };

  if (backends.loading) return <div className="tool-panel"><Checking /></div>;
  if (!backends.desktop && !backends.service) return <div className="tool-panel"><EnableConversion backends={backends} what="Converting to PDF/A" /></div>;

  if (run.phase === 'done' && run.result) {
    const r = run.result;
    const name = `${ctx.baseName}-pdfa-${r.level}.pdf`;
    return (
      <div className="tool-panel">
        <div className="tool-result" role="status" data-testid="convert-result">
          <strong>Converted to PDF/A-{r.level}</strong> ({formatBytes(r.pdf.length)}).
          <div className="cv-hint">The file was rebuilt for long-term archiving: fonts embedded, colours tagged, metadata added. Form fields, comments and digital signatures may be flattened or removed — keep your original.</div>
          {replaced && <div>The editor now shows the PDF/A version. Undo restores the original.</div>}
        </div>
        {check.phase === 'done' && check.result && <ValidationReportView report={check.result} />}
        {check.error && <div className="tool-error" role="alert">{check.error}</div>}
        {check.phase === 'working' && check.progress && <CancellableProgress progress={check.progress} onCancel={check.cancel} />}
        <div className="tool-actions">
          {validator && check.phase === 'idle' && (
            <button type="button" className="signdlg__btn" onClick={() => validate(r.pdf, r.level)}>Validate result</button>
          )}
          <button type="button" className="signdlg__btn" disabled={replaced} onClick={() => { ctx.replaceDocument(r.pdf); setReplaced(true); }}>
            {replaced ? 'Replaced in editor' : 'Replace in editor'}
          </button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => ctx.download(r.pdf, name)}>Download {name}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="tool-panel">
      <fieldset className="tool-options" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>PDF/A level</legend>
        {LEVELS.map((l, i) => (
          <label key={l.id} className="tool-option">
            <span><input type="radio" name="cv-level" checked={level === l.id} onChange={() => setLevel(l.id)} autoFocus={i === 0} /> <strong>{l.title}</strong></span>
            <span className="cv-hint">{l.hint}</span>
            {l.badge && <span className="tool-option__badge">{l.badge}</span>}
          </label>
        ))}
      </fieldset>
      {backend ? <WhereItRuns backend={backend} /> : (
        <EnableConversion backends={backends} what="Converting to PDF/A" />
      )}
      {run.error && <div className="tool-error" role="alert">{run.error}</div>}
      {run.phase === 'working' && run.progress ? (
        <CancellableProgress progress={run.progress} onCancel={run.cancel} />
      ) : (
        <div className="tool-actions">
          {backends.service && <ServiceSettings compact onSaved={backends.reload} />}
          <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={!backend} onClick={start}>Convert to PDF/A</button>
        </div>
      )}
    </div>
  );
}

export const tool: ToolDef = {
  id: 'pdf-to-pdfa',
  title: 'Convert to PDF/A',
  description: 'Make an archival PDF/A-1b, -2b or -3b copy for long-term storage',
  icon: 'save',
  category: 'convert',
  runsOn: 'converter',
  Panel: PdfaPanel,
};
