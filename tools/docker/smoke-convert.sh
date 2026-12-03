#!/usr/bin/env bash
# Smoke test for the conversion API image (services/convert): starts it alone
# (no Gotenberg / veraPDF) and checks /health, /openapi.json and that /v1/*
# refuses calls without the token. The full-stack test is
# tools/render-parity/verify-convert-docker.mjs.
#
#   tools/docker/smoke-convert.sh [image]     (default casual-pdf-convert:local)
set -euo pipefail

IMAGE="${1:-casual-pdf-convert:local}"
PORT="${SMOKE_PORT:-18090}"
NAME="cpdf-convert-smoke-$$"
BASE="http://127.0.0.1:$PORT"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

docker run -d --name "$NAME" --read-only --tmpfs /tmp -p "$PORT:8090" \
  -e CONVERT_TOKEN=smoke-test-token-0123456789 "$IMAGE" >/dev/null

# Alone, /health answers 503 "degraded" (Gotenberg isn't there); any JSON
# answer with our version proves the API is up.
health=""
for _ in $(seq 1 30); do
  health=$(curl -s "$BASE/health" 2>/dev/null || true)
  [ -n "$health" ] && break
  sleep 1
done
echo "health: $health"
grep -q '"version":"' <<<"$health" || { echo "FAIL /health never answered"; docker logs "$NAME"; exit 1; }
if [ -n "${EXPECT_VERSION:-}" ]; then
  grep -q "\"version\":\"$EXPECT_VERSION\"" <<<"$health" || { echo "FAIL version is not $EXPECT_VERSION"; exit 1; }
fi
[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/openapi.json")" = 200 ] || { echo "FAIL /openapi.json"; exit 1; }
[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/v1/capabilities")" = 401 ] || { echo "FAIL /v1 without token must be 401"; exit 1; }
[ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer smoke-test-token-0123456789' "$BASE/v1/capabilities")" = 200 ] \
  || { echo "FAIL /v1/capabilities with token"; exit 1; }
echo "convert image smoke: PASS"
