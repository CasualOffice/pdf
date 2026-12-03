// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Per-table export actions (Copy as CSV · Download CSV · Copy as Markdown) and
 * a small preview grid — shared by "Convert scan to editable PDF" (Recreate
 * review) and "Extract tables".
 */
import type { ExportTable } from '@casualoffice/pdf/tools/extract-tables';
import { tableCsv, tableFileName, tableMarkdown } from '@casualoffice/pdf/tools/extract-tables';
import type { ToolContext } from './types';

export async function copyText(ctx: ToolContext, text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    ctx.notify?.(`${what} copied to the clipboard.`);
  } catch {
    ctx.notify?.('Your browser didn’t allow copying. Use Download instead.', { kind: 'error' });
  }
}

export function downloadText(ctx: ToolContext, text: string, fileName: string, type: string) {
  // UTF-8 BOM so spreadsheet apps read accented characters correctly.
  ctx.download(new Blob([type === 'text/csv' ? '﻿' : '', text], { type: `${type};charset=utf-8` }), fileName);
}

export function TablePreview({ t, max = 6 }: { t: ExportTable; max?: number }) {
  const rows = t.rows.slice(0, max);
  return (
    <div className="xtable-preview">
      <table>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (i === 0 && t.header
                ? <th key={j} style={{ textAlign: t.align[j] === 'right' ? 'right' : 'left' }}>{c}</th>
                : <td key={j} style={{ textAlign: t.align[j] === 'right' ? 'right' : 'left' }}>{c}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
      {t.rows.length > max && <span className="pe-muted">…and {t.rows.length - max} more rows</span>}
    </div>
  );
}

export function TableActions({ ctx, t, base, label }: { ctx: ToolContext; t: ExportTable; base: string; label: string }) {
  return (
    <div className="pe-row" role="group" aria-label={`${label} export`}>
      <button type="button" className="signdlg__btn" onClick={() => void copyText(ctx, tableCsv(t), `${label} (CSV)`)}>Copy as CSV</button>
      <button type="button" className="signdlg__btn" onClick={() => downloadText(ctx, tableCsv(t), tableFileName(base, t), 'text/csv')}>Download CSV</button>
      <button type="button" className="signdlg__btn" onClick={() => void copyText(ctx, tableMarkdown(t), `${label} (Markdown)`)}>Copy as Markdown</button>
    </div>
  );
}
