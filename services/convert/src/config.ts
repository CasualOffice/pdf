// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/** Service configuration, read once from the environment (see README.md). */
export interface Config {
  port: number;
  /** Shared bearer token. Required unless `allowNoAuth` (local development only). */
  token: string;
  allowNoAuth: boolean;
  /** Origins allowed to call the API from a browser (the editor's origin). `*` allows any. */
  corsOrigins: string[];
  /** Largest accepted upload, in bytes. */
  maxBytes: number;
  /** Per-request deadline for the whole conversion, in ms. */
  timeoutMs: number;
  /** Requests processed at once; more get 503 + Retry-After. */
  maxConcurrent: number;
  gotenbergUrl: string;
  /** veraPDF REST base URL; empty disables validation. */
  verapdfUrl: string;
  /** PDF → Word / PowerPoint needs LibreOffice inside this container. */
  officeEnabled: boolean;
  sofficePath: string;
  /** URL → PDF: allow private / loopback addresses (off: SSRF guard). */
  allowPrivateUrls: boolean;
  /** URL → PDF at all (off by default would surprise; on, guarded). */
  urlEnabled: boolean;
}

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v != null && v !== '' && Number.isFinite(n) && n > 0 ? n : d;
};
const bool = (v: string | undefined, d: boolean) => (v == null || v === '' ? d : /^(1|true|yes|on)$/i.test(v));

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const cfg: Config = {
    port: num(env.PORT, 8090),
    token: env.CONVERT_TOKEN ?? '',
    allowNoAuth: bool(env.CONVERT_ALLOW_NO_AUTH, false),
    corsOrigins: (env.CONVERT_CORS_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
    maxBytes: num(env.CONVERT_MAX_MB, 50) * 1024 * 1024,
    timeoutMs: num(env.CONVERT_TIMEOUT_S, 120) * 1000,
    maxConcurrent: num(env.CONVERT_MAX_CONCURRENT, 4),
    gotenbergUrl: (env.GOTENBERG_URL ?? 'http://gotenberg:3000').replace(/\/$/, ''),
    verapdfUrl: (env.VERAPDF_URL ?? 'http://verapdf:8080').replace(/\/$/, ''),
    officeEnabled: bool(env.CONVERT_OFFICE, true),
    sofficePath: env.SOFFICE_PATH ?? 'soffice',
    allowPrivateUrls: bool(env.CONVERT_URL_ALLOW_PRIVATE, false),
    urlEnabled: bool(env.CONVERT_URL_ENABLED, true),
  };
  if (!cfg.token && !cfg.allowNoAuth) {
    throw new Error('CONVERT_TOKEN is not set. Set a long random token (or CONVERT_ALLOW_NO_AUTH=1 for local development only).');
  }
  return cfg;
}
