// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Every step Batch mode offers: each hub tool with a `batch` spec, plus three
 * batch-only steps whose single-document form lives elsewhere in the editor
 * (Watermark → Page furniture dialog, OCR → "Recognize text", Merge → Insert PDF).
 */
import type { BatchField, BatchOptions } from '@casualoffice/pdf/tools/batch';
import type { BatchSpec, ToolDef } from './types';

export interface BatchStepDef {
  id: string;
  title: string;
  icon: string;
  description: string;
  batch: BatchSpec;
}

const EXTRA: BatchStepDef[] = [
  {
    id: 'merge',
    title: 'Merge PDFs',
    icon: 'file-plus',
    description: 'Combine all files into one PDF, in list order',
    batch: {
      suffix: 'merged',
      kind: 'combine',
      defaults: { outputName: 'merged' },
      fields: [{ key: 'outputName', label: 'Merged file name', type: 'text', placeholder: 'merged', required: true }],
      summary: (o) => `into “${o.outputName || 'merged'}.pdf”`,
    },
  },
  {
    id: 'ocr',
    title: 'Make searchable (OCR)',
    icon: 'scan',
    description: 'Recognise text in scanned pages so they can be searched and copied',
    batch: {
      suffix: 'searchable',
      defaults: { onlyScanned: true },
      fields: [{ key: 'onlyScanned', label: 'Only pages without text (recommended)', type: 'checkbox', help: 'Pages that already have text are left alone. The recognition model (~21 MB) downloads once.' }],
      summary: (o) => (o.onlyScanned ? 'scanned pages only' : 'every page'),
    },
  },
  {
    id: 'watermark',
    title: 'Watermark',
    icon: 'stamp',
    description: 'Stamp text diagonally across every page',
    batch: {
      suffix: 'watermarked',
      defaults: { text: 'CONFIDENTIAL', opacity: 30, fontSize: 60, color: '#808080' },
      fields: [
        { key: 'text', label: 'Text', type: 'text', required: true, placeholder: 'CONFIDENTIAL' },
        { key: 'opacity', label: 'Opacity (%)', type: 'number', min: 5, max: 100 },
        { key: 'fontSize', label: 'Size (pt)', type: 'number', min: 12, max: 200 },
        { key: 'color', label: 'Colour', type: 'select', options: [{ value: '#808080', label: 'Grey' }, { value: '#d32f2f', label: 'Red' }, { value: '#1d4ed8', label: 'Blue' }, { value: '#000000', label: 'Black' }] },
      ],
      summary: (o) => `“${o.text}”`,
      validate: (o) => (!String(o.text ?? '').trim() ? 'Enter the watermark text.' : null),
    },
  },
];

// Display order: the common pipeline first (OCR → Compress → numbers → Protect).
const ORDER = ['ocr', 'compress', 'page-numbers', 'watermark', 'rotate', 'flatten', 'properties', 'protect', 'unlock', 'split', 'merge', 'pdf-to-images', 'images-to-pdf'];

export function batchSteps(tools: ToolDef[]): BatchStepDef[] {
  const fromTools = tools.filter((t) => t.batch).map((t) => ({ id: t.id, title: t.title, icon: t.icon, description: t.description, batch: t.batch! }));
  const all = [...fromTools, ...EXTRA];
  return all.sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99));
}

export const secretKeys = (def: BatchStepDef | undefined): string[] => (def?.batch.fields ?? []).filter((f) => f.type === 'password').map((f) => f.key);

/** Options a step's form shows: defaults overlaid with saved values. */
export function withDefaults(def: BatchStepDef, options: BatchOptions): BatchOptions {
  return { ...def.batch.defaults, ...options };
}

/** First plain-language problem with a step's options (required fields + validate). */
export function stepProblem(def: BatchStepDef, o: BatchOptions): string | null {
  for (const f of def.batch.fields as BatchField[]) {
    if ((f.type === 'text' || f.type === 'password') && f.required && !String(o[f.key] ?? '').trim()) return `${def.title}: enter “${f.label}”.`;
  }
  const v = def.batch.validate?.(o);
  return v ? `${def.title}: ${v.replace(/^./, (c) => c.toLowerCase())}` : null;
}
