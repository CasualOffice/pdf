// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Request builders for Gotenberg 8 (Apache-2.0; runs LibreOffice + Chromium in
 * its OWN container — we only speak HTTP to it). Pure: each returns the route +
 * multipart form, so they are unit-tested without a server.
 *
 * Routes used (Gotenberg 8 docs, verified against gotenberg/gotenberg:8.40.0):
 *   POST /forms/libreoffice/convert        files, pdfa, pdfua   (Office/ODF/RTF/TXT/CSV → PDF)
 *   POST /forms/chromium/convert/html      files=index.html     (HTML → PDF)
 *   POST /forms/chromium/convert/markdown  files=index.html + *.md, `{{ toHTML "x.md" }}`
 *   POST /forms/chromium/convert/url       url
 *   POST /forms/pdfengines/convert         files, pdfa          (PDF → PDF/A)
 */

export type SourceKind = 'office' | 'html' | 'markdown';

/** Extensions accepted for → PDF, and which Gotenberg module handles them. */
export const TO_PDF_EXT: Record<string, SourceKind> = {
  doc: 'office', docx: 'office', odt: 'office', rtf: 'office', txt: 'office',
  xls: 'office', xlsx: 'office', ods: 'office', csv: 'office',
  ppt: 'office', pptx: 'office', odp: 'office',
  html: 'html', htm: 'html',
  md: 'markdown', markdown: 'markdown',
};

export const PDFA_LEVELS = ['1b', '2b', '3b'] as const;
export type PdfaLevel = (typeof PDFA_LEVELS)[number];
export const pdfaParam = (l: PdfaLevel) => `PDF/A-${l}`;

export function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : '';
}

/** Gotenberg picks the converter from the file extension, so keep it; drop the
 *  rest of the user's file name (never forwarded, never logged). */
export function safeName(name: string, fallbackExt: string): string {
  const ext = extOf(name) || fallbackExt;
  return `document.${ext}`;
}

const MD_TEMPLATE = (mdName: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>Document</title>
<style>
  body { font-family: "Liberation Sans", Arial, sans-serif; font-size: 11pt; line-height: 1.5; margin: 0; color: #111; }
  h1, h2, h3 { line-height: 1.25; }
  pre, code { font-family: "Liberation Mono", monospace; font-size: 10pt; }
  pre { background: #f4f4f4; padding: 8px; white-space: pre-wrap; }
  table { border-collapse: collapse; } td, th { border: 1px solid #999; padding: 4px 6px; }
  img { max-width: 100%; }
</style></head>
<body>{{ toHTML "${mdName}" }}</body></html>`;

export interface GotenbergRequest {
  path: string;
  form: FormData;
}

const blob = (bytes: Uint8Array, type = 'application/octet-stream') => new Blob([bytes as BlobPart], { type });

export function buildToPdf(file: { name: string; bytes: Uint8Array }, opts: { pdfa?: PdfaLevel; pdfua?: boolean } = {}): GotenbergRequest {
  const ext = extOf(file.name);
  const kind = TO_PDF_EXT[ext];
  if (!kind) throw new RangeError(`unsupported:${ext}`);
  const form = new FormData();
  let path: string;
  if (kind === 'office') {
    path = '/forms/libreoffice/convert';
    form.append('files', blob(file.bytes), safeName(file.name, ext));
  } else if (kind === 'html') {
    path = '/forms/chromium/convert/html';
    form.append('files', blob(file.bytes, 'text/html'), 'index.html');
  } else {
    path = '/forms/chromium/convert/markdown';
    form.append('files', blob(new TextEncoder().encode(MD_TEMPLATE('document.md')), 'text/html'), 'index.html');
    form.append('files', blob(file.bytes, 'text/markdown'), 'document.md');
  }
  if (opts.pdfa) form.append('pdfa', pdfaParam(opts.pdfa));
  if (opts.pdfua) form.append('pdfua', 'true');
  return { path, form };
}

export function buildUrlToPdf(url: string, opts: { pdfa?: PdfaLevel; pdfua?: boolean } = {}): GotenbergRequest {
  const form = new FormData();
  form.append('url', url);
  if (opts.pdfa) form.append('pdfa', pdfaParam(opts.pdfa));
  if (opts.pdfua) form.append('pdfua', 'true');
  return { path: '/forms/chromium/convert/url', form };
}

export function buildPdfA(bytes: Uint8Array, level: PdfaLevel): GotenbergRequest {
  const form = new FormData();
  form.append('files', blob(bytes, 'application/pdf'), 'document.pdf');
  form.append('pdfa', pdfaParam(level));
  return { path: '/forms/pdfengines/convert', form };
}

/** veraPDF REST profiles (`GET /api/profiles/ids` on verapdf/rest:v1.30.4). */
export const VALIDATION_PROFILES = ['auto', '1a', '1b', '2a', '2b', '2u', '3a', '3b', '3u', '4', '4e', '4f', 'ua1', 'ua2'] as const;
export type ValidationProfile = (typeof VALIDATION_PROFILES)[number];

export function buildValidate(bytes: Uint8Array, profile: ValidationProfile): { path: string; form: FormData } {
  const form = new FormData();
  form.append('file', blob(bytes, 'application/pdf'), 'document.pdf');
  return { path: `/api/validate/${profile}`, form };
}
