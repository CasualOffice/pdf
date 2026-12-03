// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared pieces of the Convert tools: which backend runs a conversion (this
 * device via the desktop app, or the user's own conversion server), the
 * "Runs on …" line, and the "how to enable conversion" panel + server settings
 * shown instead of an error when neither is available.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConvertBackend, ConvertOp, DesktopStatus, ServiceStatus, ServiceConfig } from '@casualoffice/pdf/convert';

const URL_KEY = 'cpdf.convert.url';
const TOKEN_KEY = 'cpdf.convert.token';
const ENV_URL = (import.meta.env.VITE_CONVERT_URL as string | undefined) ?? '';
const ENV_TOKEN = (import.meta.env.VITE_CONVERT_TOKEN as string | undefined) ?? '';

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

/** Explains how to enable conversion; includes the server settings form. */
export function EnableConversion({ backends, what }: { backends: Backends; what: string }) {
  const d = backends.desktopStatus;
  const s = backends.serviceStatus;
  return (
    <div className="cv-enable" data-testid="convert-enable">
      <p><strong>{what} needs a converter.</strong> Casual PDF never sends your files to a third party — conversion runs on your own machines. Choose one:</p>
      <ol className="cv-enable__list">
        <li>
          <strong>The desktop app</strong> converts on this computer with LibreOffice.
          {d.state === 'missing' && (
            <> LibreOffice wasn’t found — <a href={d.downloadUrl ?? 'https://www.libreoffice.org/download/download-libreoffice/'} target="_blank" rel="noreferrer">download LibreOffice</a> (free), then reopen this tool.</>
          )}
          {d.state === 'no-command' && <> This desktop build doesn’t include local conversion yet — update the app, or use a server below.</>}
          {d.state === 'ok' && <> It’s installed, but can’t do this particular conversion — use a server below.</>}
        </li>
        <li>
          <strong>Your own conversion server</strong> (a Docker container next to your collaboration server — see <code>services/convert</code>).
          {s.state === 'error' && <span className="cv-enable__err" role="alert"> {s.error.message}</span>}
          <ServiceSettings onSaved={backends.reload} />
        </li>
      </ol>
    </div>
  );
}

export function ServiceSettings({ onSaved, compact }: { onSaved: () => void; compact?: boolean }) {
  const initial = serviceConfig();
  const [url, setUrl] = useState(initial.url);
  const [token, setToken] = useState(initial.token ?? '');
  const [open, setOpen] = useState(!compact);
  const urlRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open && compact) urlRef.current?.focus(); }, [open, compact]);
  if (!open) {
    return <button type="button" className="cv-link" onClick={() => setOpen(true)}>Conversion server settings…</button>;
  }
  return (
    <form className="cv-settings" onSubmit={(e) => { e.preventDefault(); saveServiceConfig({ url, token }); onSaved(); }}>
      <label>Server address
        <input ref={urlRef} type="url" inputMode="url" placeholder="https://convert.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label>Access token
        <input type="password" autoComplete="off" placeholder="CONVERT_TOKEN from the server’s .env" value={token} onChange={(e) => setToken(e.target.value)} />
      </label>
      <p className="cv-hint">Saved in this browser only. Your administrator can also build the editor with <code>VITE_CONVERT_URL</code>.</p>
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
