// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/** Entry point: `node --experimental-strip-types src/main.ts` (Node ≥ 22.6). */
import { createServer } from 'node:http';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { loadConfig } from './config.ts';
import { createHandler, VERSION } from './app.ts';
import { officeRunner } from './office.ts';

const cfg = loadConfig();
const officeAvailable = cfg.officeEnabled && spawnSync(cfg.sofficePath, ['--version'], { timeout: 30_000 }).status === 0;

const handler = createHandler(cfg, {
  fetch,
  runOffice: officeAvailable ? officeRunner(cfg.sofficePath) : null,
  lookup: (host) => lookup(host, { all: true }),
  openapi: () => readFile(new URL('../openapi.json', import.meta.url), 'utf8'),
});

const server = createServer((req, res) => { void handler(req, res); });
server.requestTimeout = cfg.timeoutMs + 30_000;
server.listen(cfg.port, () => {
  console.log(`[convert] v${VERSION} listening on :${cfg.port} — gotenberg ${cfg.gotenbergUrl}, verapdf ${cfg.verapdfUrl || 'off'}, office ${officeAvailable ? 'on' : 'off'}, auth ${cfg.token ? 'token' : 'NONE (dev)'}, max ${Math.round(cfg.maxBytes / 1048576)} MB`);
});
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => server.close(() => process.exit(0)));
