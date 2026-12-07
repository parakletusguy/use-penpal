#!/bin/sh
set -eu

fixture=$(mktemp -d)
clamd_pid=
cleanup() {
  result=$?
  if [ -n "$clamd_pid" ]; then
    kill "$clamd_pid" 2>/dev/null || true
    wait "$clamd_pid" 2>/dev/null || true
  fi
  if [ "$result" -ne 0 ] && [ -f "$fixture/clamd.log" ]; then
    cat "$fixture/clamd.log" >&2
  fi
  rm -rf -- "$fixture"
}
trap cleanup EXIT

mkdir "$fixture/signatures"
export PENPAL_TEST_SCAN_MARKER='PenPalScannerLocalContractTest-9fd124a5'
signature=$(printf '%s' "$PENPAL_TEST_SCAN_MARKER" | od -An -v -tx1 | tr -d ' \n')
printf 'PenPal.Test.BenignMarker:0:*:%s\n' "$signature" > "$fixture/signatures/fixture.ndb"
export PENPAL_TEST_CLAMD_SOCKET="$fixture/clamd.sock"
cat > "$fixture/clamd.conf" <<CONFIG
DatabaseDirectory $fixture/signatures
LocalSocket $PENPAL_TEST_CLAMD_SOCKET
Foreground yes
StreamMaxLength 3M
MaxFileSize 3M
AlertExceedsMax yes
AlertEncrypted yes
CONFIG

clamd --version
clamd --config-file="$fixture/clamd.conf" > "$fixture/clamd.log" 2>&1 &
clamd_pid=$!
attempt=0
until [ -S "$PENPAL_TEST_CLAMD_SOCKET" ]; do
  if [ "$attempt" -ge 20 ] || ! kill -0 "$clamd_pid" 2>/dev/null; then
    echo 'The test ClamAV daemon did not start.' >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 1
done
node --test workers/upload-scan/clamd.integration.mjs
