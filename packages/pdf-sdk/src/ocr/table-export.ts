// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Export what "Recreate as digital document" / "Extract tables" found:
 * per-table CSV / Markdown, all tables as a ZIP of CSV files, and the whole
 * document as Markdown (headings, paragraphs, lists and tables in reading
 * order; page furniture — running headers, footers, page numbers — left out).
 * Pure apart from the ZIP Blob.
 */
import type { Block, TableGrid, TextBlock } from './layout-core.ts';
import { mdText, toCsv, toMarkdown, type ColAlign } from './table-core.ts';
import { ZipStoreWriter } from '../tools/zip-store.ts';

export interface ExportTable {
  /** 1-based page (output page for recreated documents, source page for Extract tables). */
  page: number;
  /** 1-based table number on that page. */
  index: number;
  rows: string[][];
  header: boolean;
  align: ColAlign[];
  /** Detected from the text layout (no ruling lines, or only some). */
  inferred: boolean;
}

/** The text of a recreated table grid, cell by cell. */
export function gridRows(g: TableGrid): string[][] {
  return g.cells.map((r) => r.map((c) => c.slice().sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0).map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim()));
}

/** All tables of analysed pages (`blocks` per page), in reading order. */
export function tablesOfPages(pages: { blocks: Block[] }[]): ExportTable[] {
  const out: ExportTable[] = [];
  pages.forEach((p, pi) => {
    let n = 0;
    for (const b of p.blocks) {
      if (b.kind !== 'table') continue;
      const g = b.grid;
      out.push({ page: pi + 1, index: ++n, rows: gridRows(g), header: !!g.header, align: g.align ?? g.xs.slice(1).map(() => 'left'), inferred: !!g.inferred });
    }
  });
  return out;
}

export const tableFileName = (base: string, t: Pick<ExportTable, 'page' | 'index'>) => `${base}-page${t.page}-table${t.index}.csv`;

/** One CSV per table in a ZIP (UTF-8 with BOM so spreadsheet apps read accents right). */
export function tablesZip(base: string, tables: ExportTable[]): Blob {
  const zip = new ZipStoreWriter();
  const enc = new TextEncoder();
  for (const t of tables) zip.add(tableFileName(base, t), enc.encode('﻿' + toCsv(t.rows)));
  return zip.finish();
}

export const tableCsv = (t: ExportTable) => toCsv(t.rows);
export const tableMarkdown = (t: ExportTable) => toMarkdown(t.rows, { header: t.header, align: t.align });

/** Markdown of every table, each under a "Page N, table M" heading. */
export function tablesMarkdown(tables: ExportTable[]): string {
  return tables.map((t) => `## Page ${t.page}, table ${t.index}\n\n${tableMarkdown(t)}`).join('\n');
}

/** The whole recreated document as Markdown, in reading order. */
export function pagesToMarkdown(pages: { blocks: Block[] }[]): string {
  const parts: string[] = [];
  for (const p of pages) {
    for (const b of p.blocks) {
      if (b.kind === 'table') {
        const g = b.grid;
        parts.push(toMarkdown(gridRows(g), { header: !!g.header, align: g.align }).trimEnd());
      } else if (b.kind === 'figure') parts.push('*(picture)*');
      else if (b.kind === 'rule') parts.push('---');
      else {
        const t = b as TextBlock;
        if (t.kind === 'header' || t.kind === 'footer') continue;
        const text = mdText(t.text);
        if (t.kind === 'heading') parts.push(`${'#'.repeat(Math.min(6, t.level ?? 2))} ${text}`);
        else if (t.kind === 'list-item') parts.push(`${t.marker && /\d/.test(t.marker) ? t.marker.replace(')', '.') : '-'} ${text}`);
        else parts.push(text);
      }
    }
  }
  // Consecutive list items stay one list (single newline); everything else is its own paragraph.
  let md = '';
  parts.forEach((s, i) => {
    const prev = parts[i - 1];
    const isItem = /^(-|\d+\.) /.test(s);
    md += i === 0 ? s : (isItem && prev && /^(-|\d+\.) /.test(prev) ? '\n' : '\n\n') + s;
  });
  return md + '\n';
}
