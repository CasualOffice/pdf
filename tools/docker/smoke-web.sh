#!/usr/bin/env bash
# Smoke test for the web image (root Dockerfile): starts it read-only, checks
# routes, MIME types, headers and the runtime config, then (when Playwright is
# installed in tools/render-parity) loads the editor with sample.pdf.
#
#   tools/docker/smoke-web.sh [image]        (default casual-pdf:local)
set -euo pipefail

IMAGE="${1:-casual-pdf:local}"
PORT="${SMOKE_PORT:-18080}"
NAME="cpdf-smoke-$$"
BASE="http://127.0.0.1:$PORT"
fail=0

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$NAME" --read-only --tmpfs /tmp -p "$PORT:8080" \
  -e CASUAL_PDF_CONVERT_URL=http://localhost:8090 \
  -e CASUAL_PDF_COLLAB_URL='ws://localhost:1234/yjs' \
  -e 'CASUAL_PDF_CONVERT_TOKEN=tok"en\x' \
  -e "CASUAL_PDF_CROSS_ORIGIN_ISOLATION=${SMOKE_ISOLATION:-false}" \
  "$IMAGE" >/dev/null

for _ in $(seq 1 30); do
  curl -fsS "$BASE/healthz" >/dev/null 2>&1 && break
  sleep 1
done

check() { # path expected-status [content-type-prefix]
  local got ct
  got=$(curl -s -o /dev/null -w '%{http_code}' "$BASE$1")
  ct=$(curl -s -o /dev/null -w '%{content_type}' "$BASE$1")
  if [ "$got" != "$2" ] || { [ -n "${3:-}" ] && [[ "$ct" != "$3"* ]]; }; then
    echo "FAIL $1 → $got $ct (want $2 ${3:-})"; fail=1
  else
    echo "ok   $1 → $got $ct"
  fi
}

check /healthz 200 text/plain
check / 200 text/html
check /app/ 200 text/html
check /app 301
check /split-pdf/ 200 text/html
check /site/ 301
check /does-not-exist 404 text/html
check /app/assets/does-not-exist.js 404
check /app/deep/link 200 text/html   # SPA fallback
check /app/config.js 200 application/javascript
check /app/sample.pdf 200 application/pdf

wasm=$(docker exec "$NAME" sh -c 'cd /usr/share/nginx/html/app/assets && ls *.wasm | head -1')
check "/app/assets/$wasm" 200 application/wasm

hdr=$(curl -sI "$BASE/app/")
for h in 'content-security-policy:' 'x-content-type-options: nosniff' 'cache-control: no-cache' 'referrer-policy:'; do
  grep -qi "^$h" <<<"$hdr" && echo "ok   /app/ header $h" || { echo "FAIL /app/ header $h missing"; fail=1; }
done
grep -qi '^server: nginx/' <<<"$hdr" && { echo "FAIL server version exposed"; fail=1; } || echo "ok   server version hidden"
grep -qi '^cache-control: public, max-age=31536000, immutable' <<<"$(curl -sI "$BASE/app/assets/$wasm")" \
  && echo "ok   hashed assets immutable" || { echo "FAIL assets cache-control"; fail=1; }
grep -qi '^content-encoding: gzip' <<<"$(curl -sI -H 'Accept-Encoding: gzip' "$BASE/app/assets/$wasm")" \
  && echo "ok   wasm gzip" || { echo "FAIL wasm not gzipped"; fail=1; }

cfg=$(curl -s "$BASE/app/config.js")
grep -q '"convertUrl": "http://localhost:8090"' <<<"$cfg" && grep -q '"collabUrl": "ws://localhost:1234/yjs"' <<<"$cfg" \
  && grep -qF '"convertToken": "tok\"en\\x"' <<<"$cfg" \
  && echo "ok   runtime config written + escaped" || { echo "FAIL runtime config:"; echo "$cfg"; fail=1; }

# Browser check (optional): editor loads sample.pdf, page 1 renders, config applied.
here=$(cd "$(dirname "$0")" && pwd)
if [ -d "$here/../render-parity/node_modules/playwright-core" ]; then
  node "$here/smoke-web-browser.mjs" "$BASE" || fail=1
else
  echo "skip browser check (run npm install in tools/render-parity)"
fi

[ "$fail" = 0 ] && echo "web image smoke: PASS" || { echo "web image smoke: FAIL"; docker logs "$NAME" | tail -20; exit 1; }
