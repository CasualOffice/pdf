/* tslint:disable */
/* eslint-disable */

/**
 * Redaction result across the wasm boundary: the new PDF bytes plus the pages
 * the core couldn't redact confidently (caller flattens those).
 */
export class RedactResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly bytes: Uint8Array;
    readonly low_confidence_pages: Uint32Array;
}

/**
 * Build identifier — proves the same crate compiles to wasm32. The PDFium
 * render path (mirroring the native module) is wired through a wasm PDFium
 * build in Phase 0.5.
 */
export function core_version(): string;

/**
 * Replace run `run_id`'s text on `page_index`; returns new PDF bytes.
 */
export function edit_text_run_wasm(pdf: Uint8Array, page_index: number, run_id: number, new_text: string): Uint8Array;

/**
 * JSON array of the editable text runs on `page_index` (for the edit overlay).
 */
export function list_text_runs_wasm(pdf: Uint8Array, page_index: number): string;

/**
 * Move run `run_id` by (dx, dy) in user space; returns new PDF bytes.
 */
export function move_text_run_wasm(pdf: Uint8Array, page_index: number, run_id: number, dx: number, dy: number): Uint8Array;

/**
 * 0 = not encrypted, 1 = restrictions only (opens freely), 2 = needs a password.
 */
export function pdf_security_status_wasm(pdf: Uint8Array): number;

/**
 * Password-protect a PDF with AES-256: `user_password` (open password,
 * required) + optional `owner_password` (empty → same as the open password)
 * + `perms` bitmask as for `restrict_pdf_wasm`.
 */
export function protect_pdf_wasm(pdf: Uint8Array, user_password: string, owner_password: string, perms: number): Uint8Array;

/**
 * Surgically redact `pdf` (true byte removal, surrounding text preserved),
 * returning the new PDF bytes + any pages that need flattening. `spec` is the
 * flat array from `parse_spec`.
 */
export function redact_pdf_wasm(pdf: Uint8Array, spec: Float64Array): RedactResult;

/**
 * Restrict PDF permissions via AES-256 (empty open password + owner password).
 * `perms` is a bitmask: 1=print, 2=copy, 4=modify, 8=annotate (set = allowed).
 */
export function restrict_pdf_wasm(pdf: Uint8Array, owner_password: string, perms: number): Uint8Array;

/**
 * Apply a detached PDF signature as an incremental update.
 */
export function sign_pdf_wasm(pdf: Uint8Array, signer_name: string, reason: string, location?: string | null, contact_info?: string | null): Uint8Array;

/**
 * Remove encryption. Errors are the codes `PASSWORD_REQUIRED`,
 * `WRONG_PASSWORD`, `NOT_ENCRYPTED`, or a parse message.
 */
export function unlock_pdf_wasm(pdf: Uint8Array, password: string): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_redactresult_free: (a: number, b: number) => void;
    readonly core_version: () => [number, number];
    readonly edit_text_run_wasm: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly list_text_runs_wasm: (a: number, b: number, c: number) => [number, number, number, number];
    readonly move_text_run_wasm: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly pdf_security_status_wasm: (a: number, b: number) => [number, number, number];
    readonly protect_pdf_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly redact_pdf_wasm: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly redactresult_bytes: (a: number) => [number, number];
    readonly redactresult_low_confidence_pages: (a: number) => [number, number];
    readonly restrict_pdf_wasm: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly sign_pdf_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly unlock_pdf_wasm: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;

/** Casual PDF: drop a trapped instance (see core-wasm.ts). */
export function __casual_reset(): void;
