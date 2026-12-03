// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * SSRF guard for URL → PDF: the converter fetches the page from INSIDE your
 * network, so by default only public http(s) addresses are allowed. (A DNS name
 * could re-resolve between this check and Chromium's fetch; the compose file
 * also keeps Gotenberg on an internal network with no route to the host.)
 */
import { isIP } from 'node:net';

export type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;

function v4Private(a: string): boolean {
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [x, y] = p;
  return x === 0 || x === 10 || x === 127 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) ||
    (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || x >= 224 || (x === 198 && (y === 18 || y === 19));
}

export function isPrivateAddress(addr: string): boolean {
  const a = addr.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(a) === 4) return v4Private(a);
  if (isIP(a) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return v4Private(mapped[1]);
    return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a);
  }
  return true;
}

export async function checkUrl(raw: string, opts: { allowPrivate: boolean; lookup: Lookup }): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new RangeError('That is not a valid web address.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new RangeError('Only http:// and https:// addresses can be converted.');
  if (u.username || u.password) throw new RangeError('Addresses with a user name or password are not allowed.');
  if (opts.allowPrivate) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new RangeError('Private and local addresses cannot be converted by this server.');
  }
  const addrs = isIP(host) ? [{ address: host, family: isIP(host) }] : await opts.lookup(host).catch(() => {
    throw new RangeError('That web address could not be found.');
  });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new RangeError('Private and local addresses cannot be converted by this server.');
  }
  return u;
}
