#!/bin/sh
# Writes the editor's runtime settings (/app/config.js, read by
# apps/web/src/runtime-config.ts) and the optional isolation headers from the
# container's environment. Runs from the nginx image's /docker-entrypoint.d
# before nginx starts. Output goes to /tmp so the image works with a read-only
# root filesystem.
#
#   CASUAL_PDF_COLLAB_URL              wss://collab.example.com/yjs
#   CASUAL_PDF_COLLAB_ALLOWED_ORIGINS  extra collab origins, comma-separated
#   CASUAL_PDF_CONVERT_URL             https://convert.example.com
#   CASUAL_PDF_CONVERT_TOKEN           conversion token (sent to every browser!)
#   CASUAL_PDF_CROSS_ORIGIN_ISOLATION  true → COOP/COEP (multi-threaded OCR)
set -eu

out=/tmp/casual-pdf
mkdir -p "$out"

# JS string literal: escape backslash and double quote, drop control chars and
# "<" (so a value can never close a script element if the file is ever inlined).
js() {
  printf '%s' "$1" | tr -d '\000-\037<' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

{
  echo '// Written at container start from CASUAL_PDF_* environment variables.'
  printf 'window.__CASUAL_PDF_CONFIG__ = {\n'
  printf '  "collabUrl": "%s",\n' "$(js "${CASUAL_PDF_COLLAB_URL:-}")"
  printf '  "collabAllowedOrigins": "%s",\n' "$(js "${CASUAL_PDF_COLLAB_ALLOWED_ORIGINS:-}")"
  printf '  "convertUrl": "%s",\n' "$(js "${CASUAL_PDF_CONVERT_URL:-}")"
  printf '  "convertToken": "%s"\n' "$(js "${CASUAL_PDF_CONVERT_TOKEN:-}")"
  printf '};\n'
} > "$out/config.js"

case "$(printf '%s' "${CASUAL_PDF_CROSS_ORIGIN_ISOLATION:-false}" | tr 'A-Z' 'a-z')" in
  1|true|yes|on)
    # credentialless (not require-corp): third-party fonts/CSS still load.
    # Browsers without credentialless support simply stay non-isolated.
    printf '%s\n' \
      'add_header Cross-Origin-Opener-Policy "same-origin" always;' \
      'add_header Cross-Origin-Embedder-Policy "credentialless" always;' > "$out/isolation.conf"
    echo "casual-pdf: cross-origin isolation ON"
    ;;
  *)
    : > "$out/isolation.conf"
    ;;
esac

echo "casual-pdf: wrote $out/config.js (collab: ${CASUAL_PDF_COLLAB_URL:-none}, convert: ${CASUAL_PDF_CONVERT_URL:-none})"
