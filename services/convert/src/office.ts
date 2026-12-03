// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * PDF → Word / PowerPoint with LibreOffice's PDF import filters. Gotenberg only
 * ever outputs PDF, so this direction runs `soffice --headless` as a SEPARATE
 * PROCESS inside this container (LibreOffice is MPL-2.0; we never link it).
 *
 * Every run gets its own temp dir + LibreOffice profile (parallel-safe) and the
 * dir is removed in `finally` — nothing is retained after the response.
 *
 * Quality (be honest in the UI): the import places each text line / image as a
 * positioned frame, so the result LOOKS like the PDF but is not reflowable prose
 * (Word) and has no real slide placeholders (PowerPoint). LibreOffice has no
 * PDF → spreadsheet import at all; PDF → Excel runs in the editor instead.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export type OfficeTarget = 'docx' | 'pptx';

export function sofficeArgs(target: OfficeTarget, profileDir: string, outDir: string, input: string): string[] {
  const [infilter, convertTo] = target === 'docx'
    ? ['writer_pdf_import', 'docx:MS Word 2007 XML']
    : ['impress_pdf_import', 'pptx:Impress MS PowerPoint 2007 XML'];
  return [
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    '--headless', '--norestore', '--nologo', '--nodefault', '--nolockcheck',
    `--infilter=${infilter}`, '--convert-to', convertTo, '--outdir', outDir, input,
  ];
}

export class OfficeError extends Error {
  code: 'timeout' | 'failed';
  constructor(code: 'timeout' | 'failed', message: string) { super(message); this.code = code; this.name = 'OfficeError'; }
}

export type RunOffice = (pdf: Uint8Array, target: OfficeTarget, opts: { timeoutMs: number; signal?: AbortSignal }) => Promise<Uint8Array>;

export function officeRunner(sofficePath: string): RunOffice {
  return async (pdf, target, { timeoutMs, signal }) => {
    const dir = await mkdtemp(join(tmpdir(), 'cpdf-convert-'));
    try {
      const input = join(dir, 'document.pdf');
      const out = join(dir, 'out');
      await writeFile(input, pdf);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(sofficePath, sofficeArgs(target, join(dir, 'profile'), out, input), { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d; });
        const kill = (code: 'timeout' | 'failed', msg: string) => { child.kill('SIGKILL'); reject(new OfficeError(code, msg)); };
        const timer = setTimeout(() => kill('timeout', 'conversion timed out'), timeoutMs);
        const onAbort = () => kill('failed', 'cancelled');
        signal?.addEventListener('abort', onAbort, { once: true });
        child.on('error', (e) => { clearTimeout(timer); reject(new OfficeError('failed', `LibreOffice could not start: ${e.message}`)); });
        child.on('close', (code) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          if (code === 0) resolve(); else reject(new OfficeError('failed', `LibreOffice exited with ${code}: ${stderr.trim().slice(-300)}`));
        });
      });
      const files = await readdir(out).catch(() => [] as string[]);
      const produced = files.find((f) => f.toLowerCase().endsWith(`.${target}`));
      if (!produced) throw new OfficeError('failed', 'LibreOffice produced no output for this PDF.');
      return new Uint8Array(await readFile(join(out, produced)));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
