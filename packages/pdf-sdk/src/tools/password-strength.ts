// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * A small, honest password-strength hint (no dictionary, no network). It
 * estimates entropy from length × character variety and penalises the obvious
 * patterns (one repeated character, runs like "1234"/"abcd", very common
 * passwords). It's a hint for the protect dialog, not a guarantee.
 */
export interface PasswordStrength {
  /** 0 = empty · 1 = weak · 2 = fair · 3 = good · 4 = strong */
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Too short' | 'Weak' | 'Fair' | 'Good' | 'Strong' | '';
  /** One short suggestion, or '' when strong. */
  tip: string;
}

const COMMON = new Set([
  'password', 'password1', 'passw0rd', '123456', '12345678', '123456789', '1234567890', 'qwerty', 'qwertyuiop',
  'abc123', 'letmein', 'welcome', 'admin', 'iloveyou', 'monkey', 'dragon', 'secret', 'football', 'baseball', '111111',
  '000000', 'sunshine', 'princess', 'master', 'login', 'changeme',
]);

function sequential(pw: string): boolean {
  if (pw.length < 4) return false;
  let up = 0;
  let down = 0;
  for (let i = 1; i < pw.length; i++) {
    const d = pw.charCodeAt(i) - pw.charCodeAt(i - 1);
    if (d === 1) up++;
    if (d === -1) down++;
  }
  return up >= pw.length - 2 || down >= pw.length - 2;
}

export function passwordStrength(pw: string): PasswordStrength {
  if (!pw) return { score: 0, label: '', tip: '' };
  if (pw.length < 6) return { score: 1, label: 'Too short', tip: 'Use at least 8 characters.' };
  if (COMMON.has(pw.toLowerCase()) || /^(.)\1+$/.test(pw) || sequential(pw)) {
    return { score: 1, label: 'Weak', tip: 'This is easy to guess. Try a few unrelated words.' };
  }
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 33;
  const bits = pw.length * Math.log2(Math.max(pool, 10));
  if (bits < 40) return { score: 1, label: 'Weak', tip: 'Make it longer — a short phrase works well.' };
  if (bits < 60) return { score: 2, label: 'Fair', tip: 'Longer is stronger — add another word.' };
  if (bits < 80) return { score: 3, label: 'Good', tip: '' };
  return { score: 4, label: 'Strong', tip: '' };
}
