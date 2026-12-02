// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// Runs Compress PDF off the main thread (see compress.ts `compressPdfInWorker`).
import { compressPdf, CompressError, type CompressLevel } from './compress.ts';

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<{ bytes: Uint8Array; level: CompressLevel }>) => {
  try {
    const result = await compressPdf(e.data.bytes, { level: e.data.level, onProgress: (progress) => post({ type: 'progress', progress }) });
    post({ type: 'result', result }, [result.bytes.buffer as ArrayBuffer]);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err), code: err instanceof CompressError ? err.code : undefined });
  }
};
