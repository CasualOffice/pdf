// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * The last signature a person added, remembered on this device (UXD-19) so a
 * multi-page contract doesn't mean redrawing it every time. Kept per identity in
 * localStorage; every access is wrapped — private windows / blocked storage just
 * mean nothing is remembered (the dialog still works).
 */
import type { SignatureInkFieldDefinition, SignatureStampFieldDefinition } from '@embedpdf/plugin-signature/react';

export type SavedSignature = SignatureInkFieldDefinition | SignatureStampFieldDefinition;

const key = (owner: string) => `cpdf:signature:${owner || 'you'}`;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64: string): ArrayBuffer {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}

export function loadSavedSignature(owner: string): SavedSignature | null {
  try {
    const raw = localStorage.getItem(key(owner));
    if (!raw) return null;
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (typeof o.previewDataUrl !== 'string' || typeof o.creationType !== 'string') return null;
    if (typeof o.imageData === 'string') o.imageData = fromBase64(o.imageData);
    return o as unknown as SavedSignature;
  } catch {
    return null;
  }
}

export function saveSignature(owner: string, sig: SavedSignature): void {
  try {
    const o: Record<string, unknown> = { ...sig };
    const img = (sig as SignatureStampFieldDefinition).imageData;
    if (img) o.imageData = toBase64(img);
    localStorage.setItem(key(owner), JSON.stringify(o));
  } catch {
    /* storage full / blocked: not remembered, nothing else breaks */
  }
}

export function forgetSignature(owner: string): void {
  try {
    localStorage.removeItem(key(owner));
  } catch {
    /* ignore */
  }
}
