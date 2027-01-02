#!/bin/sh
set -eu

image=${1:?Pass the test image as the first argument.}
folder=$(dirname "$0")
job='{"schemaVersion":1,"dataset":{"id":"7ac1c30d-7928-4ef0-9c1f-905bda5b0b19","revision":2,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","parserVersion":1},"parameters":{"procedure":"descriptive","variables":[1]},"columns":[{"id":1,"name":"Measurement","type":"number"}],"rows":[[1],[2],[3]]}'
output=$(printf '%s' "$job" | sh "$folder/run-container.sh" "$image")
verify_result() {
  python3 -c 'import json, sys; run = json.load(sys.stdin); assert run["result"]["metrics"]["mean"] == 2 and run["manifest"]["dataset"]["revision"] == 2'
}
printf '%s' "$output" | verify_result

status=0
docker run --pull=never --rm --network=bridge --log-driver=none -- "$image" </dev/null || status=$?
if [ "$status" -ne 78 ]; then
  printf '%s\n' 'The container must reject a network namespace with an external interface.' >&2
  exit 1
fi

if [ "${PENPAL_TEST_ANALYSIS_SERVICE:-0}" = 1 ]; then
  output=$(printf '%s' "$job" | sh "$folder/test-service.sh" "$image")
  printf '%s' "$output" | verify_result
fi
