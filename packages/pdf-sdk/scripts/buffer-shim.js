// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// esbuild `inject` shim: modules that reference Node's global `Buffer` (@signpdf)
// get the `buffer` polyfill instead, so hosts never need a Buffer global.
export { Buffer } from 'buffer';
