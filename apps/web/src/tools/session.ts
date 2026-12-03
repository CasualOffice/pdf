// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Per-session hand-off between the app shell and tool panels that the
 * ToolContext doesn't carry. Kept in memory only — never persisted.
 */
export const toolSession = {
  /** Password the user typed to open the CURRENT document ('' if none), so
   *  Unlock PDF doesn't ask for it twice. Set by App on open; cleared on doc change. */
  openPassword: '',
  /** Option a deep link asks a hub tool to start on (`?tool=pdf-to-excel` → 'xlsx').
   *  Read once by the tool panel (`takePreset`), so a later manual open uses its default. */
  preset: '',
};

/** The deep-link preset for a tool, consumed on first read. */
export function takePreset(): string {
  const p = toolSession.preset;
  toolSession.preset = '';
  return p;
}
