// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import type { CSSProperties, MutableRefObject, ReactNode } from 'react';
import type { PageText } from './extract';
import type { FormFieldInfo, FillValue } from './ai/form';

/**
 * Interaction mode — what the user may do. Orthogonal to collab (single-user vs
 * multiplayer). See docs/ARCHITECTURE.md §2b.
 *
 *  - `view`    read-only: render, scroll, search, print.
 *  - `edit`    direct manipulation: changes apply to the overlay immediately.
 *  - `suggest` proposals: edits are recorded as pending suggestions an owner
 *              accepts (apply) or rejects (discard) — Google-Docs-style.
 */
export type Mode = 'view' | 'edit' | 'suggest';

/** Role granted on a share link / room, enforced server-side by services/collab. */
export type Role = 'viewer' | 'commenter' | 'editor' | 'signer';

/** Map a granted role to the HIGHEST mode it permits. */
export function roleToMode(role: Role): Mode {
  switch (role) {
    case 'viewer':
      return 'view';
    case 'commenter':
      return 'suggest';
    case 'editor':
    case 'signer':
      return 'edit';
  }
}

/** Every mode a role may use, least- to most-privileged. `view` is always allowed.
 *  The UI uses this to disable higher modes; the collab server enforces the real
 *  gate (`connection.readOnly`), so this is a reflection, not the security boundary. */
export function allowedModes(role: Role): Mode[] {
  switch (role) {
    case 'viewer':
      return ['view'];
    case 'commenter':
      return ['view', 'suggest'];
    case 'editor':
    case 'signer':
      return ['view', 'suggest', 'edit'];
  }
}

/** Clamp a requested mode to what `role` permits — a viewer asked to `edit` gets
 *  `view`. Defense-in-depth so the editor never renders write UI above the role. */
export function clampMode(mode: Mode, role: Role): Mode {
  return allowedModes(role).includes(mode) ? mode : roleToMode(role);
}

/** The editor's task tabs. Each groups the tools for one job, so every feature
 *  has exactly one home (Acrobat-style tool sets). */
export type TaskId = 'read' | 'comment' | 'draw' | 'edit' | 'sign' | 'redact' | 'pages';

/** A host-provided action shown in a task's toolbar (e.g. the web app's
 *  "Watermark…" or "Certify…", which live outside the SDK). */
export interface TaskAction {
  /** Where the action is surfaced: 'sign' → the Sign ▾ menu; every action is
   *  also listed in the ⌘K palette under `group`. */
  task: TaskId;
  /** All tools category: 'edit' | 'comment' | 'sign' | 'organize' | 'protect' |
   *  'convert' | 'optimize' | 'hub' (the footer link). Defaults: 'sign' tasks → 'sign'. */
  category?: string;
  /** Palette group label (defaults from `task`). */
  group?: string;
  id: string;
  label: string;
  /** Lucide-backed icon name from the SDK icon set (see ui/icons.tsx). */
  icon?: string;
  /** Tooltip / accessible description. Defaults to `label`. */
  title?: string;
  /** Keyboard shortcut shown next to the command (⌘K palette). */
  keys?: string;
  disabled?: boolean;
  onSelect: () => void;
}

/** One editor command — the single list behind the ⌘K palette AND the host's
 *  menu bar (`CasualPdfApi.getCommands`), so both always offer the same thing
 *  under the same name, shortcut and enabled/checked state. */
export interface EditorCommand {
  id: string;
  label: string;
  group: string;
  keys?: string;
  icon?: string;
  disabled?: boolean;
  /** For toggles (panels, spread, full screen…): whether it's on now. */
  checked?: boolean;
  run: () => void;
}

/** Collab connection. Omit on `CasualPdfProps` for solo / local-persistence mode. */
export interface CollabConfig {
  /** Hocuspocus WebSocket URL of services/collab, e.g. `wss://collab.example/yjs`. */
  url: string;
  /** Room / document name. */
  room: string;
  /** Optional share token (resolved to a role server-side). */
  token?: string;
}

/** Local user identity — used for suggestion authorship and collab presence. */
export interface Identity {
  name: string;
  color?: string;
}

/** Imperative handle the host can call (e.g. from app menus) once the viewer is
 *  ready. Populated on the `apiRef` prop. Null until a document is loaded. */
export interface CasualPdfApi {
  undo(): void;
  redo(): void;
  /** True when there is at least one annotation-history entry to undo. */
  canUndo(): boolean;
  /** True when there is at least one annotation-history entry to redo. */
  canRedo(): boolean;
  /** Delete the currently selected annotation(s). */
  deleteSelection(): void;
  /** Activate an annotation tool by id, or null to return to select. */
  setTool(toolId: string | null): void;
  /** Open the in-viewer find/search bar — or, when it's already open, focus
   *  and select its query (⌘F twice). */
  openSearch(): void;
  /** The editor's command list (view, pages, tools, redaction…) with live
   *  enabled/checked state — host menus are built from it. */
  getCommands(): EditorCommand[];
  /** Run an editor command by id. False when unknown or disabled. */
  runCommand(id: string): boolean;
  /** Download with an explicit file name (defaults to `document.pdf`). Threaded
   *  comments are written into the file as PDF comments and pending (unaccepted)
   *  suggestions are left out. Resolves true once the file was handed to the
   *  browser; rejects if the export failed — the caller must keep its
   *  unsaved-changes state then. */
  download(fileName?: string): Promise<boolean>;
  /** Open the visible signature flow: draw/type a signature, then click a page
   *  to place it. The host should switch to edit mode before calling this. */
  openSignature(): void;
  /** True when the document already has a visible signature annotation. */
  hasVisibleSignature(): boolean;
  /** Current document bytes (annotations/signatures baked in) for the host to
   *  post-process — e.g. apply a certified digital signature. Null if export
   *  isn't ready. `comments: true` also writes the threaded comments into the
   *  bytes (as PDF comments — for a file that leaves the editor, e.g. a recovery
   *  snapshot); `dropSuggestions: true` leaves pending suggestions out. */
  getBytes(opts?: { comments?: boolean; dropSuggestions?: boolean }): Promise<Uint8Array | null>;
  /** Name of the tool session that currently owns undo (Prepare a form, Edit
   *  text, unapplied redaction marks…), or null. While one is open, a host's
   *  ⌘Z must not fall through to a document-version undo — that would remount
   *  the viewer and throw the session's unsaved state away. */
  undoOwner(): string | null;
  /** The user's current view (zoom, position, rotation, spread, scroll
   *  direction, open panels). A host that remounts the viewer with new bytes
   *  (version undo, merged/replaced document) passes it back as
   *  `initialViewState` so the user doesn't lose their place. */
  getViewState(): Partial<ViewState> | null;

  // ── Read / navigation surface (Phase A0 — the AI DocOps tool bridge) ────────
  /** Total page count, or 0 before the document is ready. */
  pageCount(): number;
  /** Zero-based index of the page currently in view (0 before the document is ready). */
  currentPageIndex(): number;
  /** Scroll the viewer to a zero-based page index. */
  gotoPage(pageIndex: number): void;
  /** The document outline/bookmarks, flattened to `{ title, pageIndex, children }`
   *  (empty when the PDF has none). */
  getOutline(): Promise<OutlineNode[]>;
  /** Canonical text-with-coordinates for a page — the AI grounding / citation
   *  primitive (see `extract.ts`). Null if export isn't ready. */
  extractText(pageIndex: number): Promise<PageText | null>;
  /** Text for EVERY page in one pass (a single export). Used by whole-document
   *  AI retrieval (RAG-lite). Empty array if export isn't ready. */
  extractAllText(): Promise<PageText[]>;
  /** Highlight text regions on a page (AI citation source-span highlighting).
   *  `rects` are PDF user-space bounds (bottom-left), as returned by
   *  {@link extractText}. Adds a highlight annotation and scrolls to the page.
   *  Returns false when it only showed the page (View mode / read-only role —
   *  a highlight would change the document). */
  highlightRegion(pageIndex: number, rects: { left: number; bottom: number; right: number; top: number }[]): boolean | void;
  /** Add redaction MARKS on a page (AI PII redaction). `rects` are fractional
   *  top-left `{x,y,w,h}`, as returned by {@link extractText} run `frac`. This
   *  only proposes marks and enters redaction review — it NEVER removes content;
   *  the user must confirm Apply. False when refused (read-only role). */
  addRedactionMarks(pageIndex: number, rects: { x: number; y: number; w: number; h: number }[]): boolean | void;
  /** List the document's AcroForm fields (name, type, value, options). Empty
   *  array if there is no form or export isn't ready. */
  listFormFields(): Promise<FormFieldInfo[]>;
  /** Fill AcroForm fields by name and reload the viewer with the filled bytes —
   *  only after the user approves the field → value list in a confirmation
   *  dialog. Refused (`refused` = why) in View mode or for a read-only role;
   *  `declined` when the user said no. Returns which fields were filled vs skipped. */
  fillForm(values: FillValue[]): Promise<{ filled: string[]; skipped: string[]; declined?: boolean; refused?: string }>;
  /** Optional embedder for semantic (dense) retrieval — supplied by the runtime
   *  (desktop llama.cpp worker / collab server), NOT bundled in the client. When
   *  absent, `search_document` uses BM25 alone; when present, BM25 + dense fused
   *  via RRF. Returns one vector per input text. */
  embedTexts?(texts: string[]): Promise<number[][]>;
}

/** A node in the document outline returned by {@link CasualPdfApi.getOutline}. */
export interface OutlineNode {
  title: string;
  /** Destination page (zero-based), or null for a non-page target. */
  pageIndex: number | null;
  children: OutlineNode[];
}

/** The user's view of a document — everything that should survive an edit
 *  that reloads the document or a host remount. Positions are in page units
 *  (PDF points, display orientation) so they re-apply at any zoom. */
export interface ViewState {
  /** A numeric zoom level (1 = 100%) or a zoom MODE that re-fits on resize. */
  zoom: number | 'automatic' | 'fit-page' | 'fit-width';
  /** 1-based page under the viewport's top-left reading point. */
  page: number;
  /** Offset of the reading point inside that page (page units). */
  pageX: number;
  pageY: number;
  /** Where on screen that page's visible part starts (px) — non-zero when the
   *  page's top/left edge is itself in view. */
  viewportX: number;
  viewportY: number;
  /** View rotation in quarter turns (0–3). */
  rotation: 0 | 1 | 2 | 3;
  spread: 'none' | 'odd' | 'even';
  scroll: 'vertical' | 'horizontal';
  leftPanel: 'thumbs' | 'outline' | 'comments' | 'signatures' | null;
  rightPanel: 'props' | 'comments' | 'ai' | null;
}

export interface CasualPdfProps {
  /** Restore a view on the first document load — pass what
   *  `CasualPdfApi.getViewState()` returned before remounting the viewer with
   *  new bytes. Omit for a newly opened file (it gets the remembered zoom). */
  initialViewState?: Partial<ViewState>;
  /** PDF source URL. (Byte-array sources land in Phase 1.) */
  src: string;
  /** Identity of the editing session — keep it the same while the same document
   *  is being edited (version swaps, remounts) and change it when a different
   *  file is opened. Solo threaded comments are kept per session, so they
   *  survive in-place reloads and remounts. Defaults to one per mount. */
  sessionId?: string;
  /** Interaction mode. Defaults to `view`. */
  mode?: Mode;
  /** Called when the user changes mode via the toolbar's mode dropdown. When
   *  omitted, the dropdown renders as a static (read-only) indicator. */
  onModeChange?: (mode: Mode) => void;
  /** Attach to a collab server for co-editing. Omit → solo, persisted locally. */
  collab?: CollabConfig;
  /** Local user identity (authorship + presence). */
  identity?: Identity;
  /** The viewer's granted role. When set, the effective mode is clamped to what
   *  the role permits (`allowedModes`) — a reflection of the server-enforced
   *  rights, not the security boundary. Omit → all modes available (solo). */
  role?: Role;
  /** Receives an imperative API once the document is ready (for host menus). */
  apiRef?: MutableRefObject<CasualPdfApi | null>;
  /** Fired the first time the document is edited (annotation added/changed,
   *  pages organized, redaction applied). Lets the host warn before discarding
   *  unsaved work (e.g. on Open or tab close). */
  onEdited?: () => void;
  /**
   * Fired when the document bytes are replaced by an operation (redaction,
   * organize pages, or when the user exits the text-edit tool after making edits).
   * The host should reload the viewer with these bytes (e.g. via a new Blob URL
   * as the `src` prop) so that EmbedPDF's text layer re-indexes — `openDocumentBuffer`
   * skips that step. Text-edit commits use `openDocumentBuffer` internally for a
   * seamless editing experience; `onDocumentReplaced` fires once on tool deactivation.
   */
  onDocumentReplaced?: (bytes: Uint8Array, previous?: Uint8Array, earlier?: Uint8Array[]) => void;
  /**
   * Fired when the editor has ALREADY loaded new bytes in place (e.g. leaving
   * text editing) — record them (history, autosave, dirty) but do NOT reload the
   * viewer: it keeps its scroll position and nothing re-renders. When omitted,
   * the editor falls back to `onDocumentReplaced`.
   *
   * `previous` (both callbacks): the document as it was just BEFORE the operation,
   * with the user's annotations and typed form values baked in. A host that keeps
   * version undo should store it (not its own last src, which predates those
   * edits) so undo never wipes work. Absent when the editor has nothing newer.
   *
   * `earlier` (both callbacks, optional): the states BEFORE `previous`, oldest
   * first — one per annotation step the swap would otherwise make unreachable
   * (leaving text editing reloads the document, which drops its annotation
   * history). Push them, then `previous`, so ⌘Z continues one step at a time
   * through the annotations made before the text edit.
   */
  onDocumentUpdated?: (bytes: Uint8Array, previous?: Uint8Array, earlier?: Uint8Array[]) => void;
  /** Called when the undo button or Ctrl+Z is triggered from within the viewer
   *  chrome. Lets the host inject two-level undo (annotation-history first, then
   *  document-version undo). When omitted, the rail button calls annotation undo. */
  onUndo?: () => void;
  /** Symmetric with `onUndo` — called for redo actions from the viewer chrome. */
  onRedo?: () => void;
  /** Host-level undo/redo availability (e.g. a document-version stack) that the
   *  viewer's Undo/Redo buttons should also respect. */
  hostHistory?: { canUndo: boolean; canRedo: boolean };
  /** Fired when the viewer's own undo/redo availability changes (annotation
   *  history, text-edit steps) — lets host menus disable Undo/Redo honestly. */
  onHistoryChange?: (h: { canUndo: boolean; canRedo: boolean }) => void;
  /** Host actions to place in the task toolbar (one home per feature). */
  actions?: TaskAction[];
  /** Host content for the START of the editor's single header row (menu,
   *  logo, file name…). With `headerEnd`, lets the host merge its app bar into
   *  the editor header so there is ONE top bar, not two. */
  headerStart?: ReactNode;
  /** Host document-name block, centred in the top bar (Acrobat layout). */
  headerTitle?: ReactNode;
  /** Host content for the END of the header row (Share, Download, account…). */
  headerEnd?: ReactNode;
  /** Task tab to open on (e.g. a welcome-screen "Sign a PDF" shortcut). */
  initialTask?: TaskId;
  /** Editor command id (see `CasualPdfApi.getCommands`, incl. `host-<action id>`)
   *  to run ONCE, as soon as the first document is ready — e.g. a deep link
   *  `?tool=ocr` → `'ocr'`, or a host tools-hub action → `'host-tool-split'`. */
  initialCommand?: string;
  /** Called once per mount after `initialTask` / `initialCommand` were applied,
   *  so the host can clear a one-shot start request (a later remount — a new
   *  version of the document — must not re-run it). */
  onStarted?: () => void;
  /** Host-rendered "Ask AI" panel — shown as a tab of the editor's right panel. */
  aiPanel?: ReactNode;
  /** Lets an open-failure screen offer "Open another file" (host file picker). */
  onRequestOpen?: () => void;
  /** Called with the password once a password-protected PDF opened from the
   *  unlock screen — lets the host offer "Remove password" (the document's bytes
   *  stay encrypted until then). */
  onPasswordAccepted?: (password: string) => void;
  className?: string;
  style?: CSSProperties;
}
