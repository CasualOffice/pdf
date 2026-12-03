// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// Runs one file through a batch action off the main thread (see batch-steps.ts
// `processFileInWorker`). One worker per file: its memory goes when it ends.
import { processFile } from './batch-steps.ts';
import type { ChainStep } from './batch.ts';

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<{ input: { name: string; bytes: Uint8Array; password: string }; steps: ChainStep[] }>) => {
  try {
    const ac = new AbortController(); // cancel = the caller terminates this worker
    const result = await processFile(e.data.input, e.data.steps, { signal: ac.signal, onProgress: (fraction, label) => post({ type: 'progress', fraction, label }) }, true);
    const buffers = result.outputs.map((o) => o.bytes.buffer as ArrayBuffer).filter((b, i, a) => a.indexOf(b) === i && b.byteLength > 0);
    post({ type: 'result', result }, buffers);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err), name: err instanceof Error ? err.name : 'Error' });
  }
};
post({ type: 'ready' });
