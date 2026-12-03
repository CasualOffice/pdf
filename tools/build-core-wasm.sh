#!/usr/bin/env bash
# Build casual-pdf-core to wasm (wasm-bindgen, ES module) and vendor the artifact
# into the SDK so the web build needs no Rust toolchain. Run after changing the
# crate's wasm surface (e.g. src/redact.rs). Requires: rustup wasm32 target +
# wasm-pack (`cargo install wasm-pack` or brew).
#
#   tools/build-core-wasm.sh
set -euo pipefail
cd "$(dirname "$0")/.."

wasm-pack build crates/casual-pdf-core --target web --out-dir pkg --release

dest="packages/pdf-sdk/src/wasm"
mkdir -p "$dest"
cp crates/casual-pdf-core/pkg/casual_pdf_core.js \
   crates/casual-pdf-core/pkg/casual_pdf_core.d.ts \
   crates/casual-pdf-core/pkg/casual_pdf_core_bg.wasm \
   crates/casual-pdf-core/pkg/casual_pdf_core_bg.wasm.d.ts \
   "$dest/"
# Trap recovery (packages/pdf-sdk/src/core-wasm.ts): a wasm trap leaves the
# instance's shadow stack / allocator undefined, so the loader must be able to
# drop it and re-instantiate. wasm-bindgen's init() is a no-op once `wasm` is
# set, so append a reset that clears the module + every cached memory view.
cat >> "$dest/casual_pdf_core.js" <<'JS'

/** Casual PDF: forget the (trapped) instance so the next init() re-instantiates. */
export function __casual_reset() {
    wasm = undefined; wasmModule = undefined; wasmInstance = undefined;
    cachedDataViewMemory0 = null; cachedFloat64ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null; cachedUint8ArrayMemory0 = null;
}
JS
printf '\n/** Casual PDF: drop a trapped instance (see core-wasm.ts). */\nexport function __casual_reset(): void;\n' >> "$dest/casual_pdf_core.d.ts"
echo "✔ vendored core wasm → $dest"
