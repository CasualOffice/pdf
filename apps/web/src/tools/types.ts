// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Tools hub contract (iLovePDF-style tools INSIDE the editor). Every tool is
 * one file `apps/web/src/tools/<id>.tsx` exporting `tool: ToolDef`, listed in
 * `registry.ts`. Heavy work lives in the SDK (`packages/pdf-sdk/src/tools/…`,
 * pure + unit-tested, lazy-imported). Files never leave the device — except
 * `runsOn: 'converter'` tools, which may use the user's OWN conversion server.
 *
 * Every Panel MUST provide (reliability-first):
 *  - sensible defaults with the recommended option marked;
 *  - progress for anything > ~300 ms, and Cancel (honour `signal`);
 *  - plain-language errors (never a raw exception), with a way to retry;
 *  - a clear result: what changed (sizes, page counts) + the next action;
 *  - keyboard + screen-reader support (labels, focus on open, Esc handled by hub).
 */
import type { ComponentType } from 'react';
import type { BatchField, BatchOptions } from '@casualoffice/pdf/tools/batch';

export type ToolCategory = 'organize' | 'optimize' | 'convert' | 'edit' | 'security';

export interface ToolContext {
  /** Current document bytes (with unsaved annotations/edits baked). */
  getBytes(): Promise<Uint8Array>;
  /** File name without extension, for output names (e.g. `${base}-compressed.pdf`). */
  baseName: string;
  pageCount: number;
  /** 1-based current page, for "current page only" options. */
  currentPage: number;
  /** Replace the open document (goes through version undo + autosave). */
  replaceDocument(bytes: Uint8Array): void;
  /** Save a file to the user's device (PDF, ZIP, image…). */
  download(data: Uint8Array | Blob, fileName: string): void;
  /** Close the hub. */
  close(): void;
  /** Switch the hub to another tool, optionally handing it a PDF to work on
   *  instead of the open document (e.g. Scan to PDF → Convert to editable). */
  openTool?(id: string, input?: Uint8Array): void;
  /** Report a result with the app's one notification system (toast): e.g.
   *  `notify('Compressed 4.1 MB → 1.2 MB')`. Optional `action` (Undo, Show…). */
  notify?(message: string, opts?: { kind?: 'success' | 'info' | 'error'; action?: { label: string; onClick: () => void } }): void;
}

export interface ToolPanelProps {
  ctx: ToolContext;
  /** Aborted when the user closes the tool or presses Cancel in the hub. */
  signal: AbortSignal;
  /** Report busy state so the hub blocks closing mid-write (not mid-read). */
  setBusy(busy: boolean): void;
  /** A PDF handed over by another tool (`ctx.openTool`), used instead of the open document. */
  input?: Uint8Array;
}

export interface ToolDef {
  id: string;
  title: string;
  /** One line shown on the hub card. */
  description: string;
  /** SDK Icon name. */
  icon: string;
  category: ToolCategory;
  /** True if the tool can run with no document open (e.g. Images → PDF). */
  noDocument?: boolean;
  /** Where the work happens. Default `device` (in this browser). `converter` =
   *  the Convert tools: LibreOffice via the desktop app, or the user's own
   *  self-hosted conversion server (services/convert). The panel itself says
   *  which one ("Runs on: …") and how to enable one when neither is available. */
  runsOn?: 'device' | 'converter';
  Panel: ComponentType<ToolPanelProps>;
  /** Present when the tool can run in Batch mode (many files / Actions). */
  batch?: BatchSpec;
}

/**
 * Batch support for a tool. The options form is GENERATED from `fields`; the
 * engine is the same SDK function the panel uses, dispatched by the tool `id` in
 * `packages/pdf-sdk/src/tools/batch-steps.ts` (`runBatchStep`, worker-capable —
 * add the id's `case` there when giving a tool batch support).
 */
export interface BatchSpec {
  fields: BatchField[];
  defaults: BatchOptions;
  /** Output-name suffix for the default naming pattern (`{name}-compressed`). */
  suffix: string;
  /** 'each' (default): one file in → its outputs. 'combine': all files → one (Merge). */
  kind?: 'each' | 'combine';
  /** Input type for combine steps (Images → PDF takes images). Default 'pdf'. */
  accepts?: 'pdf' | 'image';
  /** Short summary of the chosen options for the step card ("Recommended"). */
  summary?(o: BatchOptions): string;
  /** Plain-language problem with the options, or null. */
  validate?(o: BatchOptions): string | null;
}
