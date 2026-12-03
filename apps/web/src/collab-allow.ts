// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Which co-editing server a `?collab=` link may connect to (security audit
 * SEC-5). A shared link is attacker-controllable: joining an arbitrary server
 * would stream the open document's annotations, comments, form values, cursor
 * and page to whoever runs it. So:
 *
 *  - the server configured at build time (`VITE_COLLAB_WS_URL`) and any origin
 *    in `VITE_COLLAB_ALLOWED_ORIGINS` (comma-separated) connect silently;
 *  - a loopback server (`localhost`, `127.0.0.1`, `[::1]`) is on the user's own
 *    machine, so it connects silently too (local dev, the E2E harness);
 *  - anything else needs the user to confirm, with the host named, first.
 *
 * Pure — unit-tested in Node.
 */

export type CollabDecision =
  | { kind: 'none' }
  | { kind: 'allow'; url: string }
  | { kind: 'confirm'; url: string; host: string }
  | { kind: 'reject'; reason: string };

/** Normalise a collab server to its Yjs endpoint (`…/yjs`). */
export function yjsEndpoint(server: string): string {
  const base = server.replace(/\/+$/, '');
  return base.endsWith('/yjs') ? base : `${base}/yjs`;
}

function originOf(raw: string): { origin: string; host: string; hostname: string; protocol: string } | null {
  try {
    const u = new URL(raw);
    return { origin: `${u.protocol}//${u.host}`, host: u.host, hostname: u.hostname, protocol: u.protocol };
  } catch {
    return null;
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Decide what to do with a collab server request.
 * @param requested the `?collab=` value (or null)
 * @param configured the build-time `VITE_COLLAB_WS_URL` (or undefined)
 * @param allowed extra allowed origins (`VITE_COLLAB_ALLOWED_ORIGINS`, comma-separated)
 */
export function decideCollabServer(requested: string | null | undefined, configured: string | undefined, allowed = ''): CollabDecision {
  const server = requested || configured;
  if (!server) return { kind: 'none' };
  const o = originOf(server);
  if (!o) return { kind: 'reject', reason: 'That co-editing link has an invalid server address.' };
  if (o.protocol !== 'ws:' && o.protocol !== 'wss:') return { kind: 'reject', reason: 'Co-editing servers must use ws:// or wss://.' };
  const url = yjsEndpoint(server);
  if (!requested) return { kind: 'allow', url }; // the deploy's own server
  const trusted = new Set<string>();
  const add = (v: string | undefined) => { const x = v ? originOf(v.trim()) : null; if (x) trusted.add(x.origin); };
  add(configured);
  for (const a of allowed.split(',')) if (a.trim()) add(a);
  if (trusted.has(o.origin) || LOOPBACK.has(o.hostname)) return { kind: 'allow', url };
  return { kind: 'confirm', url, host: o.host };
}
