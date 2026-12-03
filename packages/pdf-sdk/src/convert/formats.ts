// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/** File formats the conversion tools understand. Pure. */

export type SourceFamily = 'word' | 'excel' | 'powerpoint' | 'web' | 'markdown';

export const TO_PDF_FORMATS: Record<string, SourceFamily> = {
  docx: 'word', doc: 'word', odt: 'word', rtf: 'word', txt: 'word',
  xlsx: 'excel', xls: 'excel', ods: 'excel', csv: 'excel',
  pptx: 'powerpoint', ppt: 'powerpoint', odp: 'powerpoint',
  html: 'web', htm: 'web',
  md: 'markdown', markdown: 'markdown',
};

export const FAMILY_LABEL: Record<SourceFamily, string> = {
  word: 'Word document', excel: 'Spreadsheet', powerpoint: 'Presentation', web: 'Web page', markdown: 'Markdown',
};

/** `accept` for the file picker. */
export const TO_PDF_ACCEPT = Object.keys(TO_PDF_FORMATS).map((e) => `.${e}`).join(',');

export function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : '';
}

export function familyOf(name: string): SourceFamily | null {
  return TO_PDF_FORMATS[extOf(name)] ?? null;
}

/** Extensions LibreOffice on the desktop can open directly (no Chromium there). */
export const DESKTOP_TO_PDF = new Set(['docx', 'doc', 'odt', 'rtf', 'txt', 'xlsx', 'xls', 'ods', 'csv', 'pptx', 'ppt', 'odp', 'html', 'htm']);

export type OfficeTarget = 'docx' | 'xlsx' | 'pptx';
export const OFFICE_LABEL: Record<OfficeTarget, string> = { docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' };
export const OFFICE_MIME: Record<OfficeTarget, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export type PdfaLevel = '1b' | '2b' | '3b';
export type ValidationProfile = 'auto' | '1b' | '2b' | '3b' | '1a' | '2a' | '3a' | '2u' | '3u' | '4' | 'ua1' | 'ua2';
