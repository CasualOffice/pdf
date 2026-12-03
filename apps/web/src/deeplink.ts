// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Deep links: `/app/?tool=<id>` opens the editor straight into one tool — the
// CTA of every SEO landing page on the marketing site (apps/site, one page per
// tool) points here. One table, so the site, the editor and the E2E
// (tools/render-parity/verify-tool-deeplinks.mjs) agree on the ids.
//
//  - Tools-hub tools use their registry id (`split`, `compress`, …). Tools that
//    work without a document open at once; the rest open as soon as a PDF is.
//  - Editor tools start a task (`initialTask`) or run one editor command
//    (`initialCommand`) when the PDF is ready.
//  - With no PDF open, the welcome screen says what the link is for and the
//    next PDF the user opens starts in that tool.
import type { TaskId } from '@casualoffice/pdf';
import { TOOLS } from './tools/registry';

export interface DeepLink {
  id: string;
  /** What the welcome screen calls the job ("Sign a PDF"). */
  label: string;
  /** False when the tool starts without a document (Scan to PDF, Unlock…). */
  needsDocument: boolean;
  /** Tools-hub tool id. */
  hub?: string;
  /** Editor task to start in (welcome-screen shortcuts use the same path). */
  task?: TaskId;
  /** Editor command to run once the PDF is ready (`CasualPdfApi.getCommands`). */
  command?: string;
  /** Flows the host runs itself. */
  special?: 'merge' | 'fill-form';
  /** Option the hub tool starts with (`toolSession.preset`), e.g. Excel in PDF to Office. */
  preset?: string;
}

const EDITOR_LINKS: DeepLink[] = [
  { id: 'edit-text', label: 'Edit text in a PDF', needsDocument: true, task: 'edit' },
  { id: 'sign', label: 'Sign a PDF', needsDocument: true, task: 'sign' },
  { id: 'redact', label: 'Redact a PDF', needsDocument: true, task: 'redact' },
  { id: 'annotate', label: 'Annotate a PDF', needsDocument: true, task: 'comment' },
  { id: 'organize', label: 'Organize pages', needsDocument: true, task: 'pages' },
  { id: 'ocr', label: 'Make a scanned PDF searchable (OCR)', needsDocument: true, command: 'ocr' },
  { id: 'prepare-form', label: 'Create a fillable form', needsDocument: true, command: 'prepare-form' },
  { id: 'watermark', label: 'Add a watermark, header or Bates numbers', needsDocument: true, command: 'host-furniture' },
  { id: 'fill-form', label: 'Fill in a PDF form', needsDocument: true, special: 'fill-form' },
  { id: 'merge', label: 'Merge PDFs', needsDocument: false, special: 'merge' },
  // Aliases of hub tools that start on one option (the site's /pdf-to-excel/ page).
  { id: 'pdf-to-excel', label: 'Convert a PDF to Excel', needsDocument: true, hub: 'pdf-to-office', preset: 'xlsx' },
];

/** Every deep-link id → what it opens. */
export const DEEP_LINKS: Record<string, DeepLink> = Object.fromEntries([
  ...TOOLS.map((t): [string, DeepLink] => [t.id, { id: t.id, label: t.title, needsDocument: !t.noDocument, hub: t.id }]),
  ...EDITOR_LINKS.map((l): [string, DeepLink] => [l.id, l]),
]);

/** The deep link a `?tool=` value asks for, or null (unknown ids are ignored). */
export function resolveDeepLink(id: string | null | undefined): DeepLink | null {
  if (!id) return null;
  return Object.prototype.hasOwnProperty.call(DEEP_LINKS, id) ? DEEP_LINKS[id] : null;
}

/** Whether a link changes the document, i.e. should open in Edit mode. */
export function deepLinkWrites(l: DeepLink): boolean {
  return !!(l.task || l.command || l.special);
}
