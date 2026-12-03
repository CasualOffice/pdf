// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * PDF → Word / Excel / PowerPoint. Word and PowerPoint use LibreOffice's PDF
 * import (desktop or conversion server); Excel is rebuilt on this device from
 * the PDF's positioned text (LibreOffice has no PDF → spreadsheet import).
 */
import { useState } from 'react';
import type { ToolDef, ToolPanelProps } from './types';
import { takePreset } from './session';
import { useToolRun, CancellableProgress, formatBytes } from './run-ui';
import { useBackends, WhereItRuns, EnableConversion, ServiceSettings, Checking, phaseLabel, convertErrorMessage } from './convert-ui';

type Target = 'docx' | 'xlsx' | 'pptx';

const TARGETS: { id: Target; title: string; quality: string }[] = [
  { id: 'docx', title: 'Word (.docx)', quality: 'Looks like the PDF, but each line is a positioned text box — fine for copying and small fixes, not for rewriting paragraphs.' },
  { id: 'xlsx', title: 'Excel (.xlsx)', quality: 'One sheet per page; text is placed into cells by its column alignment. Best for text-based tables. No formulas or formatting.' },
  { id: 'pptx', title: 'PowerPoint (.pptx)', quality: 'One slide per page with positioned text boxes and images — no real slide layouts.' },
];

const MIME: Record<Target, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

interface Result { bytes: Uint8Array; fileName: string; target: Target; note?: string }

function PdfToOfficePanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const backends = useBackends();
  const [target, setTarget] = useState<Target>(() => { const p = takePreset(); return p === 'xlsx' || p === 'pptx' ? p : 'docx'; });
  const run = useToolRun<Result>(signal, setBusy, 'The document couldn’t be converted.');
  const backend = target === 'xlsx' ? null : backends.pick('from-pdf', target);
  const info = TARGETS.find((t) => t.id === target)!;

  const start = () => {
    void run.start('Preparing the document…', async (sig, report) => {
      const pdf = await ctx.getBytes();
      const fileName = `${ctx.baseName}.${target}`;
      if (target === 'xlsx') {
        const { pdfToExcel } = await import('@casualoffice/pdf/convert');
        const r = await pdfToExcel(pdf, { signal: sig, onProgress: (d, t) => report({ label: `Reading page ${d} of ${t}…`, value: d / t }) });
        const note = r.rows === 0 ? 'No text was found — if this is a scan, run “Recognize text” first.' : r.emptyPages ? `${r.emptyPages} page(s) had no text.` : undefined;
        return { bytes: r.bytes, fileName, target, note };
      }
      try {
        const bytes = await backend!.fromPdf(pdf, target, { signal: sig, onPhase: (p) => report({ label: phaseLabel(p) }) });
        return { bytes, fileName, target };
      } catch (e) {
        if ((e as { code?: string })?.code === 'cancelled') throw new DOMException('cancelled', 'AbortError');
        throw new Error(convertErrorMessage(e));
      }
    });
  };

  if (run.phase === 'done' && run.result) {
    const r = run.result;
    return (
      <div className="tool-panel">
        <div className="tool-result" role="status" data-testid="convert-result">
          <strong>Done.</strong> {r.fileName} ({formatBytes(r.bytes.length)}).
          {r.note && <div>{r.note}</div>}
          <div className="cv-hint">{TARGETS.find((t) => t.id === r.target)!.quality}</div>
        </div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={run.reset}>Convert to another format</button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => ctx.download(new Blob([r.bytes.slice().buffer as ArrayBuffer], { type: MIME[r.target] }), r.fileName)}>Download {r.fileName}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="tool-panel">
      <fieldset className="tool-options" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Convert to</legend>
        {TARGETS.map((t, i) => (
          <label key={t.id} className="tool-option">
            <span><input type="radio" name="cv-target" checked={target === t.id} onChange={() => setTarget(t.id)} autoFocus={i === 0} /> <strong>{t.title}</strong></span>
            {t.id === 'xlsx' && <span className="tool-option__badge">On this device</span>}
          </label>
        ))}
      </fieldset>
      <p className="cv-hint" data-testid="convert-quality"><strong>What to expect:</strong> {info.quality}</p>
      {target === 'xlsx' ? (
        <p className="cv-where" data-testid="convert-where"><strong>Runs on:</strong> this device. The file never leaves your computer.</p>
      ) : backends.loading ? <Checking /> : backend ? <WhereItRuns backend={backend} /> : (
        <EnableConversion backends={backends} what={`PDF → ${target === 'docx' ? 'Word' : 'PowerPoint'}`} />
      )}
      {run.error && <div className="tool-error" role="alert">{run.error}</div>}
      {run.phase === 'working' && run.progress ? (
        <CancellableProgress progress={run.progress} onCancel={run.cancel} />
      ) : (
        <div className="tool-actions">
          {backends.service && target !== 'xlsx' && <ServiceSettings compact onSaved={backends.reload} />}
          <button type="button" className="signdlg__btn signdlg__btn--primary" disabled={target !== 'xlsx' && !backend} onClick={start}>
            Convert to {target === 'docx' ? 'Word' : target === 'xlsx' ? 'Excel' : 'PowerPoint'}
          </button>
        </div>
      )}
    </div>
  );
}

export const tool: ToolDef = {
  id: 'pdf-to-office',
  title: 'PDF to Word/Excel/PowerPoint',
  description: 'Export this PDF as an editable Word, Excel or PowerPoint file',
  icon: 'export',
  category: 'convert',
  runsOn: 'converter',
  Panel: PdfToOfficePanel,
};
