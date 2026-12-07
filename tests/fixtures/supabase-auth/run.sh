#!/bin/sh
set -eu

fixture=$(mktemp -d)
export PENPAL_TEST_TEMPLATES="$fixture/templates"
export PENPAL_TEST_PREVIEW_ORIGIN=https://preview.penpal.example.test
project="penpal-auth-$(basename "$fixture" | tr '[:upper:].' '[:lower:]-')"
compose() {
  docker compose -p "$project" -f tests/fixtures/supabase-auth/compose.yml "$@"
}
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    compose logs --tail 30 auth db >&2 || true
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

compose up -d --wait --wait-timeout 75
PENPAL_TEST_AUTH_ORIGIN="http://$(compose port auth 9999)" \
PENPAL_TEST_INBOX_ORIGIN="http://$(compose port inbox 8025)" \
  node --test tests/email-code-delivery.integration.mjs
