#!/bin/sh
set -eu

fixture=$(mktemp -d)
folder=$(dirname "$0")
project="penpal-scan-$(basename "$fixture" | tr '[:upper:].' '[:lower:]-')"
compose() {
  docker compose -p "$project" -f "$folder/compose.yaml" -f "$fixture/compose.yaml" "$@"
}
cleanup() {
  result=$?
  if [ "$result" -ne 0 ]; then
    compose logs --tail 35 >&2 || true
  fi
  compose down --volumes --remove-orphans || true
  rm -rf -- "$fixture"
}
trap cleanup EXIT

export PENPAL_TEST_SCAN_MARKER='PenPalScannerLocalContractTest-9fd124a5'
signature=$(printf '%s' "$PENPAL_TEST_SCAN_MARKER" | od -An -v -tx1 | tr -d ' \n')
export PENPAL_TEST_SCAN_SIGNATURE="PenPal.Test.BenignMarker:0:*:$signature"
export PENPAL_UPLOAD_SCANNER_TOKEN=$(node -p 'require("node:crypto").randomBytes(32).toString("base64url")')
export PENPAL_UPLOAD_SCANNER_PORT=0

# CI uses a synthetic signature in an isolated volume. The normal service starts FreshClam.
cat > "$fixture/compose.yaml" <<'CONFIG'
services:
  clamav:
    environment:
      PENPAL_TEST_SCAN_SIGNATURE: ${PENPAL_TEST_SCAN_SIGNATURE}
    command:
      - /bin/sh
      - -ec
      - |
        printf '%s\n' "$${PENPAL_TEST_SCAN_SIGNATURE}" > /var/lib/clamav/fixture.ndb
        exec clamd --foreground
CONFIG

compose up -d --build --wait --wait-timeout 100
address=$(compose port gateway 8091)
case "$address" in
  127.0.0.1:[0-9]*) ;;
  *) echo 'The scanner gateway must publish a loopback port only.' >&2; exit 1 ;;
esac
export PENPAL_UPLOAD_SCANNER_URL="http://$address/v1/scan"
if [ "$#" -gt 0 ]; then
  "$@"
  exit
fi

export PENPAL_TEST_SCAN_URL="$PENPAL_UPLOAD_SCANNER_URL"
node --test "$folder/clamd.integration.mjs"
compose stop -t 8 clamav
PENPAL_TEST_SCAN_UNAVAILABLE=1 node --test "$folder/clamd.integration.mjs"
