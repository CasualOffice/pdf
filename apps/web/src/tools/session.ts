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
};
