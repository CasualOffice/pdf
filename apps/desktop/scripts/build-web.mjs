// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Tauri `beforeBuildCommand`: build apps/web for the desktop app.
// PAGES_BASE=./ gives a relative asset base (./assets/…, import.meta.url-relative
// WASM) — the same build the Casual Office shell mounts at /pdf/, and what the
// Tauri asset protocol serves from the bundle root. Written in Node (not
// `PAGES_BASE=./ pnpm …`) so it also runs under Windows shells.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const res = spawnSync('pnpm', ['--filter', '@casual-pdf/web', 'build'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, PAGES_BASE: './' },
});
process.exit(res.status ?? 1);
