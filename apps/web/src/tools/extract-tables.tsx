// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Extract tables (digital PDFs): finds tables in the page text — with or
 * without ruling lines — and exports them as CSV or Markdown. Scanned pages
 * are pointed at "Convert scan to editable PDF".
 */
import { useState } from 'react';
import type { ExtractTablesResult } from '@casualoffice/pdf/tools/extract-tables';
import { parsePageRange } from '@casualoffice/pdf/tools/pageedit-util';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, plainError, useDocumentBytes } from './pageedit-ui';
import { CancellableProgress, plural, useToolRun } from './run-ui';
import { TableActions, TablePreview, downloadText } from './table-actions';
import './scan-editable.css';

function ExtractTablesPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const { bytes, error: loadError } = useDocumentBytes(ctx);
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState('');
  const run = useToolRun<ExtractTablesResult>(signal, setBusy, 'The tables couldn’t be read from this document.');

  const start = () => {
    if (!bytes) return;
    let pages: number[];
    try {
      pages = scope === 'all' ? Array.from({ length: ctx.pageCount }, (_, i) => i) : parsePageRange(range, ctx.pageCount).map((p) => p - 1);
    } catch (e) {
      run.setError(plainError(e, 'Check the page range, for example 1-3, 5.'));
      return;
    }
    void run.start('Looking for tables…', async (sig, report) => {
      const { extractTables } = await import('@casualoffice/pdf/tools/extract-tables');
      return extractTables(bytes, pages, { signal: sig, onProgress: (d, t) => report({ label: `Looking for tables — page ${Math.min(d + 1, t)} of ${t}`, value: d / Math.max(1, t) }) });
    });
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;

  if (run.phase === 'done' && run.result) {
    const r = run.result;
    return (
      <div className="tool-panel">
        <p className="pe-summary" data-testid="xtables-summary">
          {r.tables.length ? `Found ${plural(r.tables.length, 'table')}.` : 'No tables were found.'}
          {r.scanned.length > 0 && <> {r.scanned.length === 1 ? `Page ${r.scanned[0]} is` : `Pages ${r.scanned.join(', ')} are`} scanned (no text) — use “Convert scan to editable PDF” for {r.scanned.length === 1 ? 'it' : 'them'}.</>}
        </p>
        {r.tables.length > 0 && (
          <ol className="xtables-list" aria-label="Tables found">
            {r.tables.map((t) => {
              const label = `Page ${t.page}, table ${t.index}`;
              return (
                <li key={`${t.page}-${t.index}`} data-testid="xtable">
                  <strong>{label}</strong> <span className="pe-muted">{t.rows.length} rows × {t.rows[0]?.length ?? 0} columns{t.header ? ', with a header row' : ''}</span>
                  <TablePreview t={t} />
                  <TableActions ctx={ctx} t={t} base={ctx.baseName} label={label} />
                </li>
              );
            })}
          </ol>
        )}
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={run.reset}>Back</button>
          {r.tables.length > 0 && (
            <>
              <button type="button" className="signdlg__btn" onClick={async () => { const m = await import('@casualoffice/pdf/tools/extract-tables'); downloadText(ctx, m.tablesMarkdown(r.tables), `${ctx.baseName}-tables.md`, 'text/markdown'); }}>
                Download Markdown
              </button>
              <button type="button" className="signdlg__btn signdlg__btn--primary" autoFocus onClick={async () => { const m = await import('@casualoffice/pdf/tools/extract-tables'); ctx.download(m.tablesZip(ctx.baseName, r.tables), `${ctx.baseName}-tables.zip`); }}>
                Download all (.zip of CSV)
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="tool-panel">
      <fieldset className="pe-fieldset" disabled={run.phase === 'working'}>
        <legend className="pe-legend">Pages</legend>
        <div className="pe-radios">
          <label className="pe-radio"><input type="radio" name="xtables-scope" checked={scope === 'all'} onChange={() => setScope('all')} /> All pages ({ctx.pageCount})</label>
          <label className="pe-radio"><input type="radio" name="xtables-scope" checked={scope === 'range'} onChange={() => setScope('range')} /> Pages</label>
          <input className="pe-input pe-input--range" aria-label="Page range, for example 1-3, 5" placeholder="e.g. 1-3, 5" value={range} onChange={(e) => { setRange(e.target.value); setScope(e.target.value.trim() ? 'range' : 'all'); }} />
        </div>
      </fieldset>
      <p className="pe-muted">Finds tables with or without ruling lines — columns from the gaps between text, numbers right-aligned, wrapped cells joined. Export each as CSV or Markdown. Runs on this device.</p>
      {run.error && <ErrorBox message={run.error} onRetry={start} />}
      {run.phase === 'working' && run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={start} disabled={!bytes || run.phase === 'working'} data-testid="xtables-start">Find tables</button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'extract-tables',
  title: 'Extract tables',
  description: 'Find tables in a PDF and save them as CSV or Markdown',
  icon: 'thumbnails',
  category: 'convert',
  Panel: ExtractTablesPanel,
};
