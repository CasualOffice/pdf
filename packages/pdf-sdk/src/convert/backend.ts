// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * WHERE a conversion runs. Two optional backends, both on the user's own
 * machines (files never go to a third party):
 *  - `desktop` — the desktop app runs LibreOffice locally (`crates/casual-pdf-convert`,
 *    exposed through the shell's `convert_info` / `convert_document` commands);
 *  - `service` — the user's self-hosted conversion server (`services/convert`,
 *    Gotenberg + veraPDF) at a URL they configure.
 * When neither is available the UI explains how to enable one — it never fails
 * silently. Request building is pure (`serviceRequest`) for unit tests.
 */
import { DESKTOP_TO_PDF, extOf, TO_PDF_FORMATS, type OfficeTarget, type PdfaLevel, type ValidationProfile } from './formats.ts';

export type ConvertOp = 'to-pdf' | 'url-to-pdf' | 'from-pdf' | 'pdfa' | 'validate';

export type ConvertErrorCode =
  | 'unreachable' | 'unauthorized' | 'too_large' | 'unsupported_format' | 'not_pdf' | 'bad_url' | 'disabled'
  | 'busy' | 'timeout' | 'conversion_failed' | 'validation_failed' | 'upstream_unavailable' | 'cancelled' | 'unknown';

export class ConvertError extends Error {
  code: ConvertErrorCode;
  constructor(code: ConvertErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'ConvertError';
  }
}

export type Phase = 'sending' | 'converting' | 'receiving';
export interface RunOpts { signal?: AbortSignal; onPhase?: (p: Phase) => void }

export interface ConvertBackend {
  kind: 'desktop' | 'service';
  /** Plain words for "Runs on …", e.g. "this device (LibreOffice 24.8)". */
  label: string;
  supports(op: ConvertOp, detail?: string): boolean;
  toPdf(file: { name: string; bytes: Uint8Array }, o?: RunOpts & { pdfa?: PdfaLevel }): Promise<Uint8Array>;
  urlToPdf(url: string, o?: RunOpts): Promise<Uint8Array>;
  fromPdf(pdf: Uint8Array, to: Exclude<OfficeTarget, 'xlsx'>, o?: RunOpts): Promise<Uint8Array>;
  toPdfA(pdf: Uint8Array, level: PdfaLevel, o?: RunOpts): Promise<Uint8Array>;
  /** veraPDF's JSON report, unchanged (normalise with `normalizeVeraPdf`). */
  validate(pdf: Uint8Array, profile: ValidationProfile, o?: RunOpts): Promise<unknown>;
}

// ── Self-hosted service ──────────────────────────────────────────────────────

export interface ServiceCapabilities {
  toPdf: string[];
  urlToPdf: boolean;
  fromPdf: string[];
  pdfa: string[];
  validate: string[];
  maxBytes: number;
  timeoutMs: number;
}

export interface ServiceConfig { url: string; token?: string }

/** Normalise a user-typed server address ("convert.example.com:8090" → https://…). */
export function normalizeServiceUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  let u: URL;
  try { u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export interface ServiceRequest { url: string; init: RequestInit }

type ServiceCall =
  | { op: 'capabilities' }
  | { op: 'to-pdf'; file: { name: string; bytes: Uint8Array }; pdfa?: PdfaLevel }
  | { op: 'url-to-pdf'; url: string }
  | { op: 'from-pdf'; pdf: Uint8Array; to: 'docx' | 'pptx' }
  | { op: 'pdfa'; pdf: Uint8Array; level: PdfaLevel }
  | { op: 'validate'; pdf: Uint8Array; profile: ValidationProfile };

const blobOf = (b: Uint8Array, type: string) => new Blob([b.slice().buffer as ArrayBuffer], { type });

/** Build the HTTP request for one call. Pure (exported for tests). */
export function serviceRequest(cfg: ServiceConfig, call: ServiceCall): ServiceRequest {
  const base = normalizeServiceUrl(cfg.url);
  if (!base) throw new ConvertError('unreachable', 'The conversion server address is not valid.');
  const headers: Record<string, string> = {};
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
  if (call.op === 'capabilities') return { url: `${base}/v1/capabilities`, init: { method: 'GET', headers } };
  if (call.op === 'url-to-pdf') {
    headers['Content-Type'] = 'application/json';
    return { url: `${base}/v1/url-to-pdf`, init: { method: 'POST', headers, body: JSON.stringify({ url: call.url }) } };
  }
  const form = new FormData();
  let path: string;
  switch (call.op) {
    case 'to-pdf':
      path = '/v1/to-pdf';
      form.append('file', blobOf(call.file.bytes, 'application/octet-stream'), `document.${extOf(call.file.name)}`);
      if (call.pdfa) form.append('pdfa', call.pdfa);
      break;
    case 'from-pdf':
      path = '/v1/from-pdf';
      form.append('file', blobOf(call.pdf, 'application/pdf'), 'document.pdf');
      form.append('to', call.to);
      break;
    case 'pdfa':
      path = '/v1/pdfa';
      form.append('file', blobOf(call.pdf, 'application/pdf'), 'document.pdf');
      form.append('level', call.level);
      break;
    case 'validate':
      path = '/v1/validate';
      form.append('file', blobOf(call.pdf, 'application/pdf'), 'document.pdf');
      form.append('profile', call.profile);
      break;
  }
  return { url: base + path, init: { method: 'POST', headers, body: form } };
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/** Map a failed response to a plain-language ConvertError. */
export async function errorFromResponse(res: Response): Promise<ConvertError> {
  let code: ConvertErrorCode = 'unknown';
  let message = '';
  try {
    const j = (await res.json()) as { error?: { code?: string; message?: string } };
    code = (j.error?.code as ConvertErrorCode) ?? 'unknown';
    message = j.error?.message ?? '';
  } catch { /* not our JSON (proxy page etc.) */ }
  if (res.status === 401) return new ConvertError('unauthorized', message || 'The conversion server rejected the access token. Check the token in conversion settings.');
  if (res.status === 413) return new ConvertError('too_large', message || 'The file is larger than your conversion server allows.');
  if (res.status === 504) return new ConvertError('timeout', message || 'The conversion took too long and was stopped.');
  return new ConvertError(code, message || `The conversion server answered with an error (${res.status}).`);
}

export function serviceBackend(cfg: ServiceConfig, caps: ServiceCapabilities, fetchImpl: typeof fetch = fetch): ConvertBackend {
  const host = hostOf(normalizeServiceUrl(cfg.url) ?? cfg.url);
  async function call(c: ServiceCall, o: RunOpts = {}): Promise<Response> {
    const r = serviceRequest(cfg, c);
    o.onPhase?.('sending');
    let res: Response;
    try {
      res = await fetchImpl(r.url, { ...r.init, signal: o.signal });
    } catch (e) {
      if (o.signal?.aborted) throw new ConvertError('cancelled', 'Cancelled.');
      throw new ConvertError('unreachable', `Couldn’t reach your conversion server at ${host}. Check that it is running and that it allows this editor’s address (CORS).`);
    }
    if (!res.ok) throw await errorFromResponse(res);
    o.onPhase?.('receiving');
    return res;
  }
  const bytes = async (c: ServiceCall, o?: RunOpts) => {
    const res = await call(c, o);
    try { return new Uint8Array(await res.arrayBuffer()); } catch {
      if (o?.signal?.aborted) throw new ConvertError('cancelled', 'Cancelled.');
      throw new ConvertError('unreachable', 'The connection to the conversion server dropped. Please try again.');
    }
  };
  return {
    kind: 'service',
    label: `your conversion server at ${host}`,
    supports(op, detail) {
      switch (op) {
        case 'to-pdf': return !detail || caps.toPdf.includes(detail);
        case 'url-to-pdf': return caps.urlToPdf;
        case 'from-pdf': return !detail || caps.fromPdf.includes(detail);
        case 'pdfa': return !detail || caps.pdfa.includes(detail);
        case 'validate': return caps.validate.length > 0 && (!detail || caps.validate.includes(detail));
      }
    },
    toPdf: (file, o) => bytes({ op: 'to-pdf', file, pdfa: o?.pdfa }, o),
    urlToPdf: (url, o) => bytes({ op: 'url-to-pdf', url }, o),
    fromPdf: (pdf, to, o) => bytes({ op: 'from-pdf', pdf, to }, o),
    toPdfA: (pdf, level, o) => bytes({ op: 'pdfa', pdf, level }, o),
    validate: async (pdf, profile, o) => (await call({ op: 'validate', pdf, profile }, o)).json(),
  };
}

export type ServiceStatus =
  | { state: 'unset' }
  | { state: 'ok'; caps: ServiceCapabilities }
  | { state: 'error'; error: ConvertError };

/** Ask the server what it can do (also checks the token). */
export async function probeService(cfg: ServiceConfig, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<ServiceStatus> {
  if (!normalizeServiceUrl(cfg.url)) return { state: 'unset' };
  const r = serviceRequest(cfg, { op: 'capabilities' });
  try {
    const res = await fetchImpl(r.url, { ...r.init, signal: signal ?? AbortSignal.timeout(8000) });
    if (!res.ok) return { state: 'error', error: await errorFromResponse(res) };
    return { state: 'ok', caps: (await res.json()) as ServiceCapabilities };
  } catch {
    return { state: 'error', error: new ConvertError('unreachable', `Couldn’t reach your conversion server at ${hostOf(r.url)}. Check that it is running and that it allows this editor’s address (CORS).`) };
  }
}

// ── Desktop (LibreOffice on this device) ─────────────────────────────────────

/** What the desktop shell reports (`convert_info`). */
export interface DeskConvertInfo {
  /** LibreOffice found on this device. */
  available: boolean;
  version?: string;
  /** LibreOffice ≥ 7.4 (needed to choose a PDF/A level from the command line). */
  pdfa: boolean;
  /** Where to get LibreOffice when it's missing. */
  downloadUrl?: string;
}

/** The slice of `window.__deskApp__` the conversion tools use. */
export interface DeskConvertBridge {
  /** `false` when this shell build has no conversion command. */
  convertInfo(): Promise<DeskConvertInfo | false>;
  convert(bytes: Uint8Array, from: string, to: string, opts?: { pdfa?: PdfaLevel }): Promise<Uint8Array>;
}

export function desktopBackend(bridge: DeskConvertBridge, info: DeskConvertInfo): ConvertBackend {
  // Tauri `invoke` can't be aborted; the crate bounds every run with a timeout
  // and a cancelled run's result is discarded here.
  const run = async (o: RunOpts | undefined, fn: () => Promise<Uint8Array>) => {
    o?.onPhase?.('converting');
    if (o?.signal?.aborted) throw new ConvertError('cancelled', 'Cancelled.');
    let out: Uint8Array;
    try { out = await fn(); } catch (e) {
      if (o?.signal?.aborted) throw new ConvertError('cancelled', 'Cancelled.');
      const msg = String((e as Error)?.message ?? e);
      if (/timed out/i.test(msg)) throw new ConvertError('timeout', 'LibreOffice took too long and was stopped.');
      throw new ConvertError('conversion_failed', `LibreOffice could not convert this file. ${msg.replace(/^Error:\s*/, '')}`.trim());
    }
    if (o?.signal?.aborted) throw new ConvertError('cancelled', 'Cancelled.');
    return out;
  };
  const unsupported = () => Promise.reject(new ConvertError('disabled', 'This isn’t available in the desktop app.'));
  return {
    kind: 'desktop',
    label: `this device (LibreOffice${info.version ? ` ${info.version}` : ''})`,
    supports(op, detail) {
      switch (op) {
        case 'to-pdf': return !detail || DESKTOP_TO_PDF.has(detail);
        case 'from-pdf': return !detail || detail === 'docx' || detail === 'pptx';
        case 'pdfa': return info.pdfa;
        default: return false; // URL capture needs Chromium; validation needs veraPDF
      }
    },
    toPdf: (file, o) => run(o, () => bridge.convert(file.bytes, extOf(file.name), o?.pdfa ? 'pdfa' : 'pdf', { pdfa: o?.pdfa })),
    urlToPdf: unsupported,
    fromPdf: (pdf, to, o) => run(o, () => bridge.convert(pdf, 'pdf', to)),
    toPdfA: (pdf, level, o) => run(o, () => bridge.convert(pdf, 'pdf', 'pdfa', { pdfa: level })),
    validate: unsupported,
  };
}

export type DesktopStatus = { state: 'web' } | { state: 'no-command' } | { state: 'missing'; downloadUrl?: string } | { state: 'ok'; info: DeskConvertInfo };

export async function probeDesktop(bridge: DeskConvertBridge | null | undefined): Promise<DesktopStatus> {
  if (!bridge) return { state: 'web' };
  try {
    const info = await bridge.convertInfo();
    if (info === false) return { state: 'no-command' };
    return info.available ? { state: 'ok', info } : { state: 'missing', downloadUrl: info.downloadUrl };
  } catch {
    return { state: 'no-command' };
  }
}

/** Prefer this device; fall back to the configured server. */
export function pickBackend(backends: (ConvertBackend | null)[], op: ConvertOp, detail?: string): ConvertBackend | null {
  return backends.find((b): b is ConvertBackend => !!b && b.supports(op, detail)) ?? null;
}

export const isConvertible = (name: string) => !!TO_PDF_FORMATS[extOf(name)];
