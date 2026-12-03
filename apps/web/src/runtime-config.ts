// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Deploy-time settings read at RUNTIME, so one built image serves any server.
 *
 * `index.html` loads `config.js` (a classic script next to it) before the app.
 * The shipped file sets an empty object; the Docker image rewrites it at
 * container start from env vars (`docker/web/40-casual-pdf-config.sh`). A value
 * set here wins over the matching build-time `VITE_*` variable; an empty or
 * missing value falls back to it.
 */
export interface RuntimeConfig {
  /** Collaboration server WebSocket URL (`VITE_COLLAB_WS_URL`). */
  collabUrl?: string;
  /** Extra collab origins that connect without asking (`VITE_COLLAB_ALLOWED_ORIGINS`). */
  collabAllowedOrigins?: string;
  /** Conversion server URL (`VITE_CONVERT_URL`). */
  convertUrl?: string;
  /** Conversion server token (`VITE_CONVERT_TOKEN`). Public: it ships to every browser. */
  convertToken?: string;
}

declare global {
  interface Window {
    __CASUAL_PDF_CONFIG__?: RuntimeConfig;
  }
}

function read(): RuntimeConfig {
  const c = typeof window === 'undefined' ? undefined : window.__CASUAL_PDF_CONFIG__;
  return c && typeof c === 'object' ? c : {};
}

/** The runtime value for `key` when it is a non-empty string, else `fallback`. */
export function runtimeSetting(key: keyof RuntimeConfig, fallback: string | undefined): string | undefined {
  const v = read()[key];
  return typeof v === 'string' && v.trim() ? v.trim() : fallback;
}
