// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Link targets for the Add/Edit link dialog — pure, unit-tested helpers that
 * turn what the user typed into an EmbedPDF `PdfLinkTarget` and back, and
 * decide which link targets are safe to open.
 *
 * Shapes mirror `@embedpdf/models` (PdfActionType.Goto = 1, URI = 3;
 * PdfZoomMode.XYZ = 1, FitPage = 2, FitHorizontal = 3) without importing the
 * enums, so this module stays dependency-free.
 */

export type LinkKind = 'web' | 'page' | 'email';
export type LinkFit = 'page' | 'width' | 'xyz';

/** What the dialog edits. */
export interface LinkSpec {
  kind: LinkKind;
  url?: string;
  /** 1-based page number. */
  page?: number;
  fit?: LinkFit;
  email?: string;
  subject?: string;
}

/** Structural copy of EmbedPDF's PdfLinkTarget. */
export type LinkTarget =
  | { type: 'action'; action: { type: number; uri?: string; destination?: LinkDestination } }
  | { type: 'destination'; destination: LinkDestination };
export interface LinkDestination {
  pageIndex: number;
  zoom: { mode: number; params?: { x: number; y: number; zoom: number } };
  view: number[];
}

const ACTION_GOTO = 1;
const ACTION_URI = 3;
const ZOOM_XYZ = 1;
const ZOOM_FIT_PAGE = 2;
const ZOOM_FIT_WIDTH = 3;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** Schemes a link may open. Everything else (javascript:, file:, data:,
 *  launch actions…) is refused — on creation and when a PDF's link is clicked. */
const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/** Validate + normalise a web address; bare hosts get https://. */
export function normalizeWebUrl(input: string): Checked<string> {
  const raw = input.trim();
  if (!raw) return { ok: false, error: 'Enter a web address, for example example.com.' };
  if (/\s/.test(raw)) return { ok: false, error: 'A web address can’t contain spaces.' };
  // "host:8080" is a port, not a scheme.
  const withScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw) ? raw : `https://${raw.replace(/^\/\//, '')}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return { ok: false, error: 'That doesn’t look like a web address.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: u.protocol === 'mailto:' ? 'Use “Email” for email addresses.' : 'Only web (https://) links are allowed here.' };
  }
  const host = u.hostname;
  if (!host || !(host === 'localhost' || host.includes('.') || /^\[[0-9a-f:]+\]$/i.test(host))) {
    return { ok: false, error: 'Enter a full address, for example example.com.' };
  }
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return { ok: false, error: 'That doesn’t look like a web address.' };
  return { ok: true, value: u.href };
}

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

export function normalizeEmail(input: string): Checked<string> {
  const e = input.trim().replace(/^mailto:/i, '');
  if (!e) return { ok: false, error: 'Enter an email address.' };
  if (!EMAIL_RE.test(e)) return { ok: false, error: 'That doesn’t look like an email address.' };
  return { ok: true, value: e };
}

/** Turn the dialog's fields into a link target (or a plain-language error).
 *  `pageTop(i)` is the top edge of page i in PDF user space (its height for an
 *  ordinary page) — /XYZ and /FitH scroll to that edge. */
export function buildLinkTarget(spec: LinkSpec, pageCount: number, pageTop: (pageIndex: number) => number = () => 792): Checked<LinkTarget> {
  if (spec.kind === 'web') {
    const u = normalizeWebUrl(spec.url ?? '');
    return u.ok ? { ok: true, value: { type: 'action', action: { type: ACTION_URI, uri: u.value } } } : u;
  }
  if (spec.kind === 'email') {
    const e = normalizeEmail(spec.email ?? '');
    if (!e.ok) return e;
    const subject = spec.subject?.trim();
    const uri = `mailto:${e.value}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`;
    return { ok: true, value: { type: 'action', action: { type: ACTION_URI, uri } } };
  }
  const n = spec.page ?? NaN;
  if (!Number.isInteger(n) || n < 1 || n > pageCount) {
    return { ok: false, error: `Enter a page from 1 to ${pageCount}.` };
  }
  const fit = spec.fit ?? 'page';
  const top = pageTop(n - 1);
  const zoom =
    fit === 'width' ? { mode: ZOOM_FIT_WIDTH } : fit === 'xyz' ? { mode: ZOOM_XYZ, params: { x: 0, y: top, zoom: 0 } } : { mode: ZOOM_FIT_PAGE };
  const view = fit === 'width' ? [top] : [];
  return { ok: true, value: { type: 'action', action: { type: ACTION_GOTO, destination: { pageIndex: n - 1, zoom, view } } } };
}

function destOf(t: LinkTarget | undefined): LinkDestination | undefined {
  if (!t) return undefined;
  if (t.type === 'destination') return t.destination;
  return t.action.type === ACTION_GOTO || t.action.type === 2 ? t.action.destination : undefined;
}
function uriOf(t: LinkTarget | undefined): string | undefined {
  return t?.type === 'action' && t.action.type === ACTION_URI ? t.action.uri : undefined;
}

/** `decodeURIComponent` that never throws: a link inside a PDF is untrusted
 *  input, and a malformed escape (`mailto:%E0%A4%A`) must not take down the
 *  editor — it is shown as written instead. */
export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Read a target back into dialog fields (for Edit link). */
export function specFromTarget(t: LinkTarget | undefined): LinkSpec {
  const uri = uriOf(t);
  if (uri && /^mailto:/i.test(uri)) {
    const [addr, query = ''] = uri.slice(7).split('?');
    let subject = '';
    try { subject = new URLSearchParams(query).get('subject') ?? ''; } catch { /* malformed query — no subject */ }
    return { kind: 'email', email: safeDecode(addr), subject };
  }
  if (uri) return { kind: 'web', url: uri };
  const d = destOf(t);
  if (d) {
    const fit: LinkFit = d.zoom?.mode === ZOOM_FIT_WIDTH ? 'width' : d.zoom?.mode === ZOOM_XYZ ? 'xyz' : 'page';
    return { kind: 'page', page: d.pageIndex + 1, fit };
  }
  return { kind: 'web', url: '' };
}

/** One-line description for hover tooltips and menus. */
export function describeTarget(t: LinkTarget | undefined): string {
  const uri = uriOf(t);
  if (uri) return /^mailto:/i.test(uri) ? `Email ${safeDecode(uri.slice(7).split('?')[0])}` : uri;
  const d = destOf(t);
  if (d) return `Go to page ${d.pageIndex + 1}`;
  return 'No destination set';
}

/** Whether a URI from a PDF may be opened at all (http/https/mailto only). */
export function isSafeUri(uri: string): boolean {
  try {
    return SAFE_SCHEMES.has(new URL(uri).protocol);
  } catch {
    return false;
  }
}

/** Short host for the "Open example.com?" prompt. */
export function uriLabel(uri: string): string {
  try {
    const u = new URL(uri);
    if (u.protocol === 'mailto:') return safeDecode(u.pathname);
    return u.host + (u.pathname !== '/' ? u.pathname : '');
  } catch {
    return uri;
  }
}
