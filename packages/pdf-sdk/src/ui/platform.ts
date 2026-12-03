// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Shortcut labels for the platform (UXD-25): ⌘ ⇧ ⌥ on Apple devices, "Ctrl+",
 * "Shift+", "Alt+" everywhere else. Every shortcut string in the UI is written
 * Apple-style; `keyLabel` rewrites it at render time. (The handlers already
 * accept Ctrl or ⌘.)
 */
let apple: boolean | null = null;

export function isApplePlatform(): boolean {
  if (apple != null) return apple;
  if (typeof navigator === 'undefined') return (apple = true);
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = nav.userAgentData?.platform || nav.platform || nav.userAgent || '';
  return (apple = /mac|iphone|ipad|ipod/i.test(p));
}

/** "⌘⇧Z" → "Ctrl+Shift+Z" off Apple; unchanged on Apple. Works inside prose too
 *  ("Bold (⌘B)" → "Bold (Ctrl+B)"). */
export function keyLabel(s: string): string;
export function keyLabel(s: string | undefined): string | undefined;
export function keyLabel(s: string | undefined): string | undefined {
  if (!s || isApplePlatform() || !/[⌘⇧⌥⌃⏎]/.test(s)) return s;
  return s
    .replace(/⌘/g, 'Ctrl+')
    .replace(/⌃/g, 'Ctrl+')
    .replace(/⌥/g, 'Alt+')
    .replace(/⇧/g, 'Shift+')
    .replace(/⏎/g, 'Enter');
}
