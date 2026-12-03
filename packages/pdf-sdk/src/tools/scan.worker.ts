// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// Scan to PDF: edge detection + deskew + enhance off the main thread (see scan-client.ts).
import { detectBitmap, processBitmap } from './scan-raster.ts';

const post = (m: unknown) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  try {
    if (m.type === 'detect') post({ type: 'detect', id: m.id, ...detectBitmap(m.bitmap, m.maxSide) });
    else if (m.type === 'process') post({ type: 'process', id: m.id, ...(await processBitmap(m.bitmap, m.opts)) });
  } catch (err) {
    post({ type: 'error', id: m.id, message: err instanceof Error ? err.message : String(err) });
  } finally {
    m.bitmap?.close?.();
  }
};
