// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * The ONE loader for the Rust core wasm (casual-pdf-core: redaction, security,
 * text runs). Every call goes through `withCore`, which
 *
 *  - lazy-instantiates the module (retrying after a failed fetch), and
 *  - survives a wasm TRAP. A trap (stack exhaustion, a Rust panic → `unreachable`)
 *    aborts mid-call and leaves the instance's shadow-stack pointer and allocator
 *    in an undefined state: before this, ONE hostile PDF turned every later core
 *    call into "memory access out of bounds" until the page was reloaded (found
 *    by tools/render-parity/compat/fuzz.ts). On a trap we drop the instance so the
 *    next call re-instantiates a clean one, and surface a plain error.
 */
import init, { __casual_reset } from './wasm/casual_pdf_core.js';
import wasmUrl from './wasm/casual_pdf_core_bg.wasm?url';

let ready: Promise<unknown> | null = null;

function ensure(): Promise<unknown> {
  if (!ready) {
    const p = init({ module_or_path: wasmUrl });
    ready = p;
    p.catch(() => { if (ready === p) ready = null; });
  }
  return ready;
}

export class CoreTrapError extends Error {
  constructor(cause: unknown) {
    super('This file couldn’t be processed — it may be damaged.');
    this.name = 'CoreTrapError';
    (this as { cause?: unknown }).cause = cause;
  }
}

/** Run `fn` against an initialised core; a trap resets the instance. */
export async function withCore<T>(fn: () => T): Promise<T> {
  await ensure();
  try {
    return fn();
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) {
      __casual_reset();
      ready = null;
      throw new CoreTrapError(e);
    }
    throw e;
  }
}
