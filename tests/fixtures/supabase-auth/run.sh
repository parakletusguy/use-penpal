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
proxy_pid=
compose() {
  docker compose -p "$project" -f tests/fixtures/supabase-auth/compose.yml "$@"
}
cleanup() {
  status=$?
  if [ -n "$proxy_pid" ]; then
    kill "$proxy_pid" 2>/dev/null || true
    wait "$proxy_pid" 2>/dev/null || true
  fi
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
  compose exec -T db psql -X -v ON_ERROR_STOP=1 -U postgres -d "${2:-postgres}" -f - < "$1"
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
if [ "${PENPAL_TEST_WORKER_TLS:-0}" = 1 ]; then
  scanner_address=${PENPAL_UPLOAD_SCANNER_URL#http://}
  scanner_address=${scanner_address%/v1/scan}
  proxy_port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc -days 1 -subj /CN=127.0.0.1 \
    -addext 'subjectAltName=IP:127.0.0.1' -keyout "$fixture/workers.key" -out "$fixture/workers.crt"
  cat > "$fixture/nginx.conf" <<CONFIG
daemon off;
pid "$fixture/nginx.pid";
error_log stderr warn;
events { worker_connections 64; }
http {
    client_body_temp_path "$fixture/client-body";
    proxy_temp_path "$fixture/proxy-body";
    fastcgi_temp_path "$fixture/fastcgi";
    uwsgi_temp_path "$fixture/uwsgi";
    scgi_temp_path "$fixture/scgi";
    upstream penpal_analysis { server $analysis_address; }
    upstream penpal_scanner { server $scanner_address; }
    server {
        listen 127.0.0.1:$proxy_port ssl;
        ssl_protocols TLSv1.2 TLSv1.3;
        ssl_certificate "$fixture/workers.crt";
        ssl_certificate_key "$fixture/workers.key";
        include "$PWD/workers/nginx-locations.conf";
    }
}
CONFIG
  nginx -e stderr -p "$fixture" -c "$fixture/nginx.conf" &
  proxy_pid=$!
  proxy_origin="https://127.0.0.1:$proxy_port"
  check_proxy() {
    expected=$1
    shift
    actual=$(curl --silent --show-error --cacert "$fixture/workers.crt" --max-time 4 \
      --output /dev/null --write-out '%{http_code}' "$@")
    if [ "$actual" != "$expected" ]; then
      printf 'Expected HTTP %s from the worker proxy, got %s.\n' "$expected" "$actual" >&2
      return 1
    fi
  }
  curl --silent --show-error --retry 10 --retry-connrefused --retry-max-time 15 --max-time 4 \
    --cacert "$fixture/workers.crt" --output /dev/null "$proxy_origin/"
  check_proxy 404 "$proxy_origin/"
  check_proxy 401 --data-binary '{}' --header 'Content-Type: application/json' "$proxy_origin/v1/run"
  check_proxy 401 --data-binary 'sample' --header 'Content-Type: application/octet-stream' "$proxy_origin/v1/scan"
  check_proxy 413 --request POST --header 'Content-Length: 6291457' "$proxy_origin/v1/run"
  check_proxy 413 --request POST --header 'Content-Length: 3145729' "$proxy_origin/v1/scan"
  printf '%s\n' 'Worker TLS proxy verified both routes, authorization checks and body limits.'
  export PENPAL_ANALYSIS_WORKER_URL="$proxy_origin/v1/run"
  export PENPAL_UPLOAD_SCANNER_URL="$proxy_origin/v1/scan"
  export NODE_EXTRA_CA_CERTS="$fixture/workers.crt"
  node workers/verify-hosted-workers.mjs
fi
PENPAL_TEST_AUTH_ORIGIN="http://$(compose port auth 9999)" \
PENPAL_TEST_INBOX_ORIGIN="http://$(compose port inbox 8025)" \
  node --test tests/email-code-delivery.integration.mjs
apply_sql tests/fixtures/supabase-auth/verify-service-alerts.sql
apply_sql tests/fixtures/supabase-auth/verify-deletion.sql

# Recover only the disposable database. The new database shares the fixture's
# cluster roles and extensions, and is removed with the compose volume on exit.
compose exec -T db sh -eu -c '
  archive=$(mktemp)
  pg_dump -U postgres -d postgres -Fc -f "$archive"
  createdb -U postgres -T template0 penpal_restore
  pg_restore -U postgres -d penpal_restore --single-transaction "$archive"
  rm -f "$archive"
'
apply_sql tests/fixtures/supabase-auth/verify-deletion.sql penpal_restore
apply_sql tests/fixtures/supabase-auth/verify-restore.sql penpal_restore
compose exec -T db sh < tests/fixtures/supabase-auth/verify-provider-budget.sh
