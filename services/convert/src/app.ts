// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * The Casual PDF conversion API: a thin, dependency-free HTTP layer in front of
 * Gotenberg (conversion) and veraPDF (validation), plus LibreOffice for
 * PDF → Word/PowerPoint. Files are held in memory for one request only and are
 * never written to logs or kept after the response (`Cache-Control: no-store`).
 *
 * `createHandler(cfg, deps)` is pure wiring — tests inject `fetch`, the office
 * runner and DNS lookup, so every route is exercised without containers.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { Config } from './config.ts';
import {
  TO_PDF_EXT, PDFA_LEVELS, VALIDATION_PROFILES, extOf,
  buildToPdf, buildUrlToPdf, buildPdfA, buildValidate,
  type PdfaLevel, type ValidationProfile, type GotenbergRequest,
} from './gotenberg.ts';
import { checkUrl, type Lookup } from './url-guard.ts';
import type { RunOffice, OfficeTarget } from './office.ts';

export const VERSION = '0.1.0'; // = package.json version; checked by the release workflow

export interface Deps {
  fetch: typeof fetch;
  runOffice: RunOffice | null;
  lookup: Lookup;
  openapi: () => Promise<string>;
}

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function tokenOk(cfg: Config, header: string | undefined): boolean {
  if (!cfg.token) return cfg.allowNoAuth;
  const m = /^Bearer\s+(.+)$/i.exec(header ?? '');
  if (!m) return false;
  const a = Buffer.from(m[1].trim());
  const b = Buffer.from(cfg.token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cors(cfg: Config, req: IncomingMessage, res: ServerResponse) {
  const origin = String(req.headers.origin ?? '').replace(/\/$/, '');
  if (!origin) return;
  if (cfg.corsOrigins.includes('*') || cfg.corsOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', cfg.corsOrigins.includes('*') ? '*' : origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Convert-Note');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function sendFile(res: ServerResponse, bytes: Uint8Array, ext: string, note?: string) {
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="converted.${ext}"`);
  if (note) res.setHeader('X-Convert-Note', note);
  res.setHeader('Content-Length', String(bytes.length));
  res.end(bytes);
}

/** Read the body with a hard size cap (never buffers more than `max`). */
async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > max + 64 * 1024) throw new HttpError(413, 'too_large', `The file is larger than this server allows (${Math.round(max / 1048576)} MB).`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max + 64 * 1024) throw new HttpError(413, 'too_large', `The file is larger than this server allows (${Math.round(max / 1048576)} MB).`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

interface Parsed { fields: Map<string, string>; file: { name: string; bytes: Uint8Array } | null }

async function parseForm(req: IncomingMessage, cfg: Config): Promise<Parsed> {
  const type = String(req.headers['content-type'] ?? '');
  const body = await readBody(req, cfg.maxBytes);
  const fields = new Map<string, string>();
  if (/^application\/json/i.test(type)) {
    let obj: Record<string, unknown>;
    try { obj = JSON.parse(body.toString('utf8') || '{}'); } catch { throw new HttpError(400, 'bad_request', 'The request body is not valid JSON.'); }
    for (const [k, v] of Object.entries(obj)) if (typeof v === 'string' || typeof v === 'boolean') fields.set(k, String(v));
    return { fields, file: null };
  }
  if (!/^multipart\/form-data/i.test(type)) throw new HttpError(415, 'bad_request', 'Send the file as multipart/form-data.');
  let form: FormData;
  try { form = await new Response(new Uint8Array(body), { headers: { 'content-type': type } }).formData(); } catch { throw new HttpError(400, 'bad_request', 'The upload could not be read.'); }
  let file: Parsed['file'] = null;
  for (const [k, v] of form.entries()) {
    if (typeof v === 'string') fields.set(k, v);
    else if (k === 'file' && !file) {
      const bytes = new Uint8Array(await v.arrayBuffer());
      if (bytes.length > cfg.maxBytes) throw new HttpError(413, 'too_large', `The file is larger than this server allows (${Math.round(cfg.maxBytes / 1048576)} MB).`);
      file = { name: v.name || 'document', bytes };
    }
  }
  return { fields, file };
}

const needFile = (p: Parsed) => {
  if (!p.file || !p.file.bytes.length) throw new HttpError(400, 'bad_request', 'No file was sent (multipart field "file").');
  return p.file;
};
/** `%PDF-` within the first KB (the spec allows leading junk). */
export const isPdf = (b: Uint8Array) => Buffer.from(b.subarray(0, 1024)).includes('%PDF-');
const needPdf = (p: Parsed) => {
  const f = needFile(p);
  if (!isPdf(f.bytes)) throw new HttpError(415, 'not_pdf', 'That file is not a PDF.');
  return f;
};
const level = (v: string | undefined, def?: PdfaLevel): PdfaLevel | undefined => {
  if (v == null || v === '') return def;
  const l = v.toLowerCase().replace(/^pdf\/a-?/, '') as PdfaLevel;
  if (!PDFA_LEVELS.includes(l)) throw new HttpError(400, 'bad_request', `PDF/A level must be one of ${PDFA_LEVELS.join(', ')}.`);
  return l;
};

export function capabilities(cfg: Config, deps: Pick<Deps, 'runOffice'>) {
  return {
    toPdf: Object.keys(TO_PDF_EXT),
    urlToPdf: cfg.urlEnabled,
    fromPdf: deps.runOffice && cfg.officeEnabled ? (['docx', 'pptx'] as OfficeTarget[]) : [],
    pdfa: [...PDFA_LEVELS],
    validate: cfg.verapdfUrl ? [...VALIDATION_PROFILES] : [],
    maxBytes: cfg.maxBytes,
    timeoutMs: cfg.timeoutMs,
  };
}

export function createHandler(cfg: Config, deps: Deps) {
  let active = 0;

  async function gotenberg(r: GotenbergRequest, signal: AbortSignal): Promise<Uint8Array> {
    let res: Response;
    try {
      res = await deps.fetch(cfg.gotenbergUrl + r.path, { method: 'POST', body: r.form, signal });
    } catch (e) {
      if (signal.aborted) throw new HttpError(504, 'timeout', 'The conversion took too long and was stopped.');
      throw new HttpError(502, 'upstream_unavailable', 'The conversion engine (Gotenberg) is not reachable.');
    }
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 300);
      if (res.status === 503 || res.status === 504) throw new HttpError(504, 'timeout', 'The conversion took too long and was stopped.');
      throw new HttpError(422, 'conversion_failed', `The file could not be converted${text ? `: ${text}` : '.'}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL, signal: AbortSignal) {
    const p = url.pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'GET' && p === '/health') {
      const probe = async (u: string) => {
        if (!u) return false;
        try { return (await deps.fetch(u, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
      };
      const [g, v] = await Promise.all([probe(`${cfg.gotenbergUrl}/health`), probe(cfg.verapdfUrl ? `${cfg.verapdfUrl}/api/info` : '')]);
      const ok = g && (!cfg.verapdfUrl || v);
      return sendJson(res, ok ? 200 : 503, {
        status: ok ? 'ok' : 'degraded', version: VERSION,
        services: { gotenberg: g, verapdf: cfg.verapdfUrl ? v : null, office: !!deps.runOffice && cfg.officeEnabled },
      });
    }
    if (req.method === 'GET' && p === '/openapi.json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(await deps.openapi());
    }
    if (!p.startsWith('/v1/')) throw new HttpError(404, 'not_found', 'Not found.');
    if (!tokenOk(cfg, req.headers.authorization)) throw new HttpError(401, 'unauthorized', 'The access token is missing or wrong. Check the token in the editor’s conversion settings.');
    if (req.method === 'GET' && p === '/v1/capabilities') return sendJson(res, 200, capabilities(cfg, deps));
    if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Use POST.');

    if (active >= cfg.maxConcurrent) {
      res.setHeader('Retry-After', '5');
      throw new HttpError(503, 'busy', 'The conversion server is busy. Please try again in a moment.');
    }
    active++;
    try {
      const form = await parseForm(req, cfg);
      switch (p) {
        case '/v1/to-pdf': {
          const f = needFile(form);
          const ext = extOf(f.name);
          if (!TO_PDF_EXT[ext]) throw new HttpError(415, 'unsupported_format', `“.${ext || '?'}” files can’t be converted to PDF. Supported: ${Object.keys(TO_PDF_EXT).join(', ')}.`);
          const out = await gotenberg(buildToPdf(f, { pdfa: level(form.fields.get('pdfa')), pdfua: form.fields.get('pdfua') === 'true' }), signal);
          return sendFile(res, out, 'pdf');
        }
        case '/v1/url-to-pdf': {
          if (!cfg.urlEnabled) throw new HttpError(403, 'disabled', 'Web page conversion is turned off on this server.');
          let u: URL;
          try { u = await checkUrl(form.fields.get('url') ?? '', { allowPrivate: cfg.allowPrivateUrls, lookup: deps.lookup }); } catch (e) {
            throw new HttpError(400, 'bad_url', (e as Error).message);
          }
          const out = await gotenberg(buildUrlToPdf(u.href, { pdfa: level(form.fields.get('pdfa')) }), signal);
          return sendFile(res, out, 'pdf');
        }
        case '/v1/pdfa': {
          const f = needPdf(form);
          const out = await gotenberg(buildPdfA(f.bytes, level(form.fields.get('level'), '2b')!), signal);
          return sendFile(res, out, 'pdf');
        }
        case '/v1/from-pdf': {
          const f = needPdf(form);
          const to = (form.fields.get('to') ?? '').toLowerCase();
          if (to === 'xlsx') throw new HttpError(415, 'unsupported_format', 'LibreOffice cannot turn a PDF into a spreadsheet. The editor converts PDF → Excel on your device instead.');
          if (to !== 'docx' && to !== 'pptx') throw new HttpError(400, 'bad_request', 'Target must be docx or pptx.');
          if (!deps.runOffice || !cfg.officeEnabled) throw new HttpError(501, 'disabled', 'PDF → Office conversion is not installed on this server.');
          try {
            const out = await deps.runOffice(f.bytes, to, { timeoutMs: cfg.timeoutMs, signal });
            return sendFile(res, out, to, 'layout-preserving: text is placed in positioned frames');
          } catch (e) {
            if (signal.aborted || (e as { code?: string }).code === 'timeout') throw new HttpError(504, 'timeout', 'The conversion took too long and was stopped.');
            throw new HttpError(422, 'conversion_failed', 'LibreOffice could not convert this PDF.');
          }
        }
        case '/v1/validate': {
          if (!cfg.verapdfUrl) throw new HttpError(501, 'disabled', 'Validation (veraPDF) is not configured on this server.');
          const f = needPdf(form);
          const profile = (form.fields.get('profile') ?? 'auto').toLowerCase() as ValidationProfile;
          if (!VALIDATION_PROFILES.includes(profile)) throw new HttpError(400, 'bad_request', `Profile must be one of ${VALIDATION_PROFILES.join(', ')}.`);
          const r = buildValidate(f.bytes, profile);
          let vr: Response;
          try {
            vr = await deps.fetch(cfg.verapdfUrl + r.path, { method: 'POST', body: r.form, headers: { Accept: 'application/json' }, signal });
          } catch {
            if (signal.aborted) throw new HttpError(504, 'timeout', 'Validation took too long and was stopped.');
            throw new HttpError(502, 'upstream_unavailable', 'The validator (veraPDF) is not reachable.');
          }
          if (!vr.ok) throw new HttpError(422, 'validation_failed', 'The validator could not read this PDF.');
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.end(Buffer.from(await vr.arrayBuffer()));
        }
        default:
          throw new HttpError(404, 'not_found', 'Not found.');
      }
    } finally {
      active--;
    }
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    cors(cfg, req, res);
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), cfg.timeoutMs);
    // Client went away → stop the upstream work too.
    res.on('close', () => { if (!res.writableFinished) ac.abort(); });
    try {
      await route(req, res, new URL(req.url ?? '/', 'http://localhost'), ac.signal);
    } catch (e) {
      const err = e instanceof HttpError ? e : new HttpError(500, 'internal', 'Something went wrong on the conversion server.');
      if (!(e instanceof HttpError)) console.error('[convert] internal error:', (e as Error)?.message);
      if (!res.headersSent) sendJson(res, err.status, { error: { code: err.code, message: err.message } });
      else res.destroy();
    } finally {
      clearTimeout(timer);
    }
  };
}
