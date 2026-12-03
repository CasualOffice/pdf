// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared pieces of the Convert tools: which backend runs a conversion (this
 * device via the desktop app, or the user's own conversion server), the
 * "Runs on …" line, and the "how to enable conversion" panel + server settings
 * shown instead of an error when neither is available.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { runtimeSetting } from '../runtime-config';
import type { ConvertBackend, ConvertOp, DesktopStatus, ServiceStatus, ServiceConfig } from '@casualoffice/pdf/convert';

const URL_KEY = 'cpdf.convert.url';
const TOKEN_KEY = 'cpdf.convert.token';
const ENV_URL = runtimeSetting('convertUrl', import.meta.env.VITE_CONVERT_URL as string | undefined) ?? '';
const ENV_TOKEN = runtimeSetting('convertToken', import.meta.env.VITE_CONVERT_TOKEN as string | undefined) ?? '';

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private mode */ } };

/** The configured server: Settings (this browser) override `VITE_CONVERT_URL`. */
export function serviceConfig(): ServiceConfig {
  return { url: read(URL_KEY) ?? ENV_URL, token: read(TOKEN_KEY) ?? ENV_TOKEN };
}

export function saveServiceConfig(cfg: ServiceConfig) {
  write(URL_KEY, cfg.url.trim());
  write(TOKEN_KEY, (cfg.token ?? '').trim());
}

export interface Backends {
  loading: boolean;
  desktop: ConvertBackend | null;
  service: ConvertBackend | null;
  desktopStatus: DesktopStatus;
  serviceStatus: ServiceStatus;
  serviceUrl: string;
  pick(op: ConvertOp, detail?: string): ConvertBackend | null;
  reload(): void;
}

export function useBackends(): Backends {
  const [state, setState] = useState<Omit<Backends, 'pick' | 'reload'>>({
    loading: true, desktop: null, service: null, desktopStatus: { state: 'web' }, serviceStatus: { state: 'unset' }, serviceUrl: '',
  });
  const [gen, setGen] = useState(0);
  useEffect(() => {
    let live = true;
    (async () => {
      const mod = await import('@casualoffice/pdf/convert');
      const bridge = window.__deskApp__;
      const cfg = serviceConfig();
      const [desktopStatus, serviceStatus] = await Promise.all([mod.probeDesktop(bridge), mod.probeService(cfg)]);
      if (!live) return;
      setState({
        loading: false,
        desktopStatus,
        serviceStatus,
        serviceUrl: cfg.url,
        desktop: desktopStatus.state === 'ok' && bridge ? mod.desktopBackend(bridge, desktopStatus.info) : null,
        service: serviceStatus.state === 'ok' ? mod.serviceBackend(cfg, serviceStatus.caps) : null,
      });
    })().catch(() => { if (live) setState((s) => ({ ...s, loading: false })); });
    return () => { live = false; };
  }, [gen]);
  const pick = useCallback((op: ConvertOp, detail?: string) => [state.desktop, state.service].find((b) => !!b && b.supports(op, detail)) ?? null, [state.desktop, state.service]);
  return { ...state, pick, reload: () => setGen((g) => g + 1) };
}

/** "Runs on: …" — always visible before the user starts. */
export function WhereItRuns({ backend }: { backend: ConvertBackend }) {
  return (
    <p className="cv-where" data-testid="convert-where">
      <strong>Runs on:</strong> {backend.label}.{' '}
      {backend.kind === 'desktop'
        ? 'The file never leaves this computer.'
        : 'The file is sent to that server, converted, and deleted straight away — it isn’t stored.'}
    </p>
  );
}

/** Plain "this needs a converter" note for end users; server setup is tucked
 *  away under a collapsed admin section (UXD-17 — no tokens / .env / repo paths
 *  in front of people who just want to convert a file). */
export function EnableConversion({ backends, what }: { backends: Backends; what: string }) {
  const d = backends.desktopStatus;
  const s = backends.serviceStatus;
  return (
    <div className="cv-enable" data-testid="convert-enable">
      <p>
        <strong>{what} needs the Casual PDF desktop app or your organisation’s conversion server.</strong>{' '}
        Your files are never sent to a third party.
      </p>
      {d.state === 'missing' && (
        <p>The desktop app converts with LibreOffice, which wasn’t found on this computer — <a href={d.downloadUrl ?? 'https://www.libreoffice.org/download/download-libreoffice/'} target="_blank" rel="noreferrer">download LibreOffice</a> (free), then reopen this tool.</p>
      )}
      {d.state === 'no-command' && <p>This version of the desktop app can’t convert files yet — please update it.</p>}
      {d.state === 'ok' && <p>The desktop app can’t do this particular conversion.</p>}
      {s.state === 'error' && <p className="cv-enable__err" role="alert">Couldn’t reach the conversion server: {s.error.message}</p>}
      <details className="cv-admin" open={s.state === 'error' || undefined}>
        <summary>Admin: connect a server</summary>
        <ServiceSettings onSaved={backends.reload} />
      </details>
    </div>
  );
}

export function ServiceSettings({ onSaved, compact }: { onSaved: () => void; compact?: boolean }) {
  const initial = serviceConfig();
  const [url, setUrl] = useState(initial.url);
  const [token, setToken] = useState(initial.token ?? '');
  const [open, setOpen] = useState(!compact);
  const [err, setErr] = useState('');
  const urlRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open && compact) urlRef.current?.focus(); }, [open, compact]);
  if (!open) {
    return <button type="button" className="cv-link" onClick={() => setOpen(true)}>Conversion server settings…</button>;
  }
  return (
    <form
      className="cv-settings"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!url.trim()) { setErr('Enter the server address your administrator gave you.'); urlRef.current?.focus(); return; }
        if (!/^https?:\/\//i.test(url.trim())) { setErr('The address should start with https:// (or http://).'); urlRef.current?.focus(); return; }
        setErr('');
        saveServiceConfig({ url, token });
        onSaved();
      }}
    >
      <label>Server address
        <input ref={urlRef} type="url" inputMode="url" placeholder="https://convert.example.com" value={url} aria-invalid={!!err || undefined} onChange={(e) => { setUrl(e.target.value); setErr(''); }} />
      </label>
      <label>Access token
        <input type="password" autoComplete="off" placeholder="From your administrator" value={token} onChange={(e) => setToken(e.target.value)} />
      </label>
      {err && <p className="cv-enable__err" role="alert">{err}</p>}
      <p className="cv-hint">Saved in this browser only.</p>
      <div className="tool-actions">
        {compact && <button type="button" className="signdlg__btn" onClick={() => setOpen(false)}>Cancel</button>}
        <button type="submit" className="signdlg__btn signdlg__btn--primary">Save and connect</button>
      </div>
    </form>
  );
}

const PHASE_LABEL = { sending: 'Sending to the converter…', converting: 'Converting…', receiving: 'Receiving the result…' } as const;
export const phaseLabel = (p: keyof typeof PHASE_LABEL) => PHASE_LABEL[p];

/** Plain-language message for anything a conversion throws. */
export function convertErrorMessage(e: unknown): string {
  if (e && typeof e === 'object' && (e as Error).name === 'ConvertError') return (e as Error).message;
  return 'Something went wrong during the conversion. Your document is unchanged — please try again.';
}

export function Checking() {
  return <p className="cv-where" role="status">Checking where conversion can run…</p>;
}
