// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

export { CasualPdf } from './CasualPdf';
export { Icon } from './ui/icons';
// One modal-dialog behaviour (focus in / trap / Esc / restore) for SDK + host dialogs.
export { useModalDialog, setFocusReturn } from './ui/use-dialog';
export { Illustration, GuideDemo } from './ui/illustrations';
export type { IllustrationName, DemoName } from './ui/illustrations';
export { Guide, EmptyState, markGuideDone, guideSeen } from './ui/guide';
export type { ModalDialogOptions } from './ui/use-dialog';
export { ConfirmDialog } from './ui/ConfirmDialog';
export { keyLabel, isApplePlatform } from './ui/platform';
export { notify, dismissToast, Toaster } from './ui/toast';
export type { Notify, ToastOptions, ToastKind, ToastAction } from './ui/toast';
export type { IconName } from './ui/icons';
export { attachCollab } from './collab';
export type { CollabHandle } from './collab';
export { roleToMode, allowedModes, clampMode } from './modes';
export type { Mode, Role, CollabConfig, Identity, CasualPdfProps, CasualPdfApi, TaskId, TaskAction, ViewState, EditorCommand } from './modes';
// Certified signing lives behind the `@casualoffice/pdf/sign` subpath so the
// signing core only loads when a host imports it lazily.
export type { SignPdfOptions } from './sign';
export {
  createCasualPdfDoc,
  addAnnotation,
  acceptSuggestion,
  rejectSuggestion,
  readAnnotations,
  modeToState,
} from './model';
export type {
  CasualPdfDoc,
  AnnotationData,
  AnnotationType,
  EntryState,
} from './model';
// PDFium-backed text editing (Tier 2) lives in ./textedit-pdfium and is
// dynamically imported where used (chrome.tsx) so the PDFium edit path stays a
// lazy chunk; only the type is surfaced here.
export type { PdfTextRun } from './textedit-pdfium';
