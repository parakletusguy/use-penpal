#!/bin/sh
set -eu

if [ -z "${PENPAL_TEST_SCAN_MARKER:-}" ]; then
  exec sh workers/upload-scan/test-compose.sh sh "$0"
fi

fixture=$(mktemp -d)
export PENPAL_TEST_TEMPLATES="$fixture/templates"
export PENPAL_TEST_PREVIEW_ORIGIN=https://preview.penpal.example.test
export PENPAL_TEST_JWT_SECRET=$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')
project="penpal-auth-$(basename "$fixture" | tr '[:upper:].' '[:lower:]-')"
analysis_pid=
compose() {
  docker compose -p "$project" -f tests/fixtures/supabase-auth/compose.yml "$@"
}
cleanup() {
  status=$?
  if [ -n "$analysis_pid" ]; then
    kill "$analysis_pid" 2>/dev/null || true
    wait "$analysis_pid" 2>/dev/null || true
  fi
  if [ "$status" -ne 0 ]; then
    compose logs --tail 30 auth db rest >&2 || true
  fi
  compose down --volumes --remove-orphans || true
  rm -rf -- "$fixture"
}
trap cleanup EXIT

mkdir "$PENPAL_TEST_TEMPLATES"
printf '%s\n' '<h1>Existing sign-in link</h1><a href="{{ .ConfirmationURL }}">Sign in</a>' > "$fixture/magic-link.html"
printf '%s\n' '<h1>Existing confirmation link</h1><a href="{{ .ConfirmationURL }}">Confirm email</a>' > "$fixture/confirmation.html"
for kind in magic-link confirmation; do
  go run supabase/templates/preview.go "$PENPAL_TEST_PREVIEW_ORIGIN" "$kind" \
    "$fixture/$kind.html" "$PENPAL_TEST_TEMPLATES/$kind.html"
done

compose up -d --wait --wait-timeout 75 db inbox templates auth
apply_sql() {
  compose exec -T db psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -f - < "$1"
}
apply_sql tests/fixtures/supabase-auth/postgrest.sql
for migration in supabase/migrations/*.sql; do
  printf 'Applying %s\n' "$(basename "$migration")"
  apply_sql "$migration"
done
compose up -d rest
export PENPAL_TEST_DATABASE_ORIGIN="http://$(compose port rest 3000)"
curl --silent --show-error --fail --retry 10 --retry-all-errors --retry-max-time 25 --max-time 3 \
  "$PENPAL_TEST_DATABASE_ORIGIN/" > /dev/null
PENPAL_ANALYSIS_IMAGE=$(docker build --quiet workers/analysis)
PENPAL_ANALYSIS_WORKER_TOKEN=$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')
PENPAL_ANALYSIS_RUNNER_SHA256=$(sha256sum workers/analysis/runner.py | cut -d ' ' -f 1)
export PENPAL_ANALYSIS_IMAGE PENPAL_ANALYSIS_WORKER_TOKEN PENPAL_ANALYSIS_RUNNER_SHA256
PENPAL_ANALYSIS_GATEWAY_PORT=0 python3 workers/analysis/gateway.py > "$fixture/analysis-gateway" &
analysis_pid=$!
for attempt in 1 2 3 4 5; do
  [ -s "$fixture/analysis-gateway" ] && break
  kill -0 "$analysis_pid"
  sleep 1
done
analysis_address=$(sed -n 's/^Analysis gateway listening on //p' "$fixture/analysis-gateway")
if [ -z "$analysis_address" ]; then
  printf '%s\n' 'The analysis gateway did not announce a listening address.' >&2
  exit 1
fi
export PENPAL_ANALYSIS_WORKER_URL="http://$analysis_address/v1/run"
PENPAL_TEST_AUTH_ORIGIN="http://$(compose port auth 9999)" \
PENPAL_TEST_INBOX_ORIGIN="http://$(compose port inbox 8025)" \
  node --test tests/email-code-delivery.integration.mjs
