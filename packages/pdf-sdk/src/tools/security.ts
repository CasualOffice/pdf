// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * PDF security tools over the Rust core (casual-pdf-core → wasm, lopdf AES-256):
 *
 *  - `protectPdf`  — add an OPEN password (nobody can read the file without it)
 *                    plus optional owner password + permission flags;
 *  - `unlockPdf`   — remove encryption: restrictions-only files need no password,
 *                    files with an open password need the user or owner password;
 *  - `pdfSecurity` — classify a file without a password.
 *
 * Everything runs on the device; the wasm is lazy-loaded on first use. Errors are
 * `SecurityError`s with a stable `code` so the UI can say something useful.
 */
import { protect_pdf_wasm, unlock_pdf_wasm, pdf_security_status_wasm } from '../wasm/casual_pdf_core.js';
import { withCore } from '../core-wasm';

export type SecurityErrorCode = 'PASSWORD_REQUIRED' | 'WRONG_PASSWORD' | 'NOT_ENCRYPTED' | 'ALREADY_ENCRYPTED' | 'UNREADABLE' | 'DECRYPT_FAILED';

export class SecurityError extends Error {
  constructor(public code: SecurityErrorCode, message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

function toSecurityError(e: unknown): SecurityError {
  const raw = e instanceof Error ? e.message : String(e);
  switch (raw) {
    case 'PASSWORD_REQUIRED': return new SecurityError('PASSWORD_REQUIRED', 'This PDF needs its password to be unlocked.');
    case 'WRONG_PASSWORD': return new SecurityError('WRONG_PASSWORD', 'That password didn’t work. Check it and try again.');
    case 'NOT_ENCRYPTED': return new SecurityError('NOT_ENCRYPTED', 'This PDF has no password or restrictions to remove.');
    case 'DECRYPT_FAILED': return new SecurityError('DECRYPT_FAILED', 'This PDF’s encryption couldn’t be removed cleanly, so nothing was changed. Try the other password (the open password if you used the permissions password, or the other way round).');
  }
  if (/already encrypted/i.test(raw)) {
    return new SecurityError('ALREADY_ENCRYPTED', 'This PDF already has a password. Remove it first (Unlock PDF), then protect it again.');
  }
  return new SecurityError('UNREADABLE', 'This file couldn’t be read as a PDF. It may be damaged.');
}

/** Which actions the protected PDF permits. Anything omitted/false is denied. */
export interface PdfPermissions {
  print?: boolean;
  copy?: boolean;
  modify?: boolean;
  annotate?: boolean;
}

export const ALL_PERMISSIONS: Required<PdfPermissions> = { print: true, copy: true, modify: true, annotate: true };

function permBits(allow: PdfPermissions): number {
  return (allow.print ? 1 : 0) | (allow.copy ? 2 : 0) | (allow.modify ? 4 : 0) | (allow.annotate ? 8 : 0);
}

export interface ProtectOptions {
  /** Required: the password needed to open the file. */
  openPassword: string;
  /** Optional: the password that gates changing permissions. Empty → same as the
   *  open password (anyone who can open it can also change what's allowed). */
  ownerPassword?: string;
  /** Allowed actions; defaults to everything. */
  allow?: PdfPermissions;
}

/** AES-256-encrypt `pdf` with an open password. Throws `SecurityError`. */
export async function protectPdf(pdf: Uint8Array, opts: ProtectOptions): Promise<Uint8Array> {
  if (!opts.openPassword) throw new SecurityError('PASSWORD_REQUIRED', 'Enter a password to protect the file.');
  try {
    return await withCore(() => protect_pdf_wasm(pdf, opts.openPassword, opts.ownerPassword ?? '', permBits(opts.allow ?? ALL_PERMISSIONS)));
  } catch (e) {
    throw toSecurityError(e);
  }
}

/** Remove all encryption from `pdf`. `password` may be empty for restrictions-only
 *  files. Throws `SecurityError` (PASSWORD_REQUIRED / WRONG_PASSWORD / NOT_ENCRYPTED…). */
export async function unlockPdf(pdf: Uint8Array, password = '', opts: { verify?: boolean } = {}): Promise<Uint8Array> {
  let out: Uint8Array;
  try {
    out = await withCore(() => unlock_pdf_wasm(pdf, password));
  } catch (e) {
    throw toSecurityError(e);
  }
  // Fail closed (audit FUN-1): the unlocked file must READ the same as the locked
  // one in PDFium — same pages, same text. Never hand back still-encrypted bytes
  // marked as unencrypted (blank pages). Skipped only when PDFium itself can't
  // open the source (nothing to compare against).
  if (opts.verify !== false) await assertUnlockedMatches(pdf, password, out);
  return out;
}

async function assertUnlockedMatches(locked: Uint8Array, password: string, plain: Uint8Array): Promise<void> {
  const { openPdfiumDocument } = await import('../textedit-pdfium.ts');
  let src;
  try {
    src = await openPdfiumDocument(locked, password);
  } catch {
    return; // PDFium can't read the original either — the Rust core's own check stands
  }
  src.close();
  const { assertSameDocument } = await import('./render.ts');
  try {
    await assertSameDocument(locked, plain, { beforePassword: password, ignoreBlankBefore: true });
  } catch {
    throw new SecurityError('DECRYPT_FAILED', 'This PDF’s encryption couldn’t be removed cleanly, so nothing was changed. Try the other password (the open password if you used the permissions password, or the other way round).');
  }
}

/** `none` = plain PDF · `restricted` = opens freely but has permission restrictions
 *  · `password` = needs a password to open. */
export type PdfSecurity = 'none' | 'restricted' | 'password';

export async function pdfSecurity(pdf: Uint8Array): Promise<PdfSecurity> {
  let s: number;
  try {
    s = await withCore(() => pdf_security_status_wasm(pdf));
  } catch (e) {
    throw toSecurityError(e);
  }
  return s === 2 ? 'password' : s === 1 ? 'restricted' : 'none';
}

export { passwordStrength, type PasswordStrength } from './password-strength';
