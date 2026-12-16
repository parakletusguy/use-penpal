#!/bin/sh
set -eu

image=${1:?Pass the test image as the first argument.}
folder=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
fixture=$(mktemp -d /tmp/penpal-analysis-ci.XXXXXX)
unit="$(basename "$fixture" | tr '[:upper:].' '[:lower:]-').service"
unit_dir=/run/systemd/system
drop_in="$unit_dir/$unit.d/test.conf"

cleanup() {
  result=$?
  if [ "$result" -ne 0 ]; then
    sudo journalctl -u "$unit" --no-pager -n 30 >&2 || true
  fi
  sudo systemctl stop "$unit" || true
  sudo rm -f -- "$unit_dir/$unit" "$drop_in"
  sudo rmdir -- "$unit_dir/$unit.d" || true
  sudo systemctl daemon-reload
  rm -rf -- "$fixture"
}
trap cleanup EXIT

umask 077
token=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
image_id=$(docker image inspect --format '{{.Id}}' "$image")
cat > "$fixture/gateway.env" <<CONFIG
PENPAL_ANALYSIS_IMAGE=$image_id
PENPAL_ANALYSIS_WORKER_TOKEN=$token
PENPAL_ANALYSIS_GATEWAY_PORT=0
CONFIG
cat > "$fixture/test.conf" <<CONFIG
[Service]
User=$(id -un)
WorkingDirectory=$fixture
EnvironmentFile=
EnvironmentFile=$fixture/gateway.env
ExecStart=
ExecStart=/usr/bin/python3 "$folder/gateway.py"
CONFIG

sudo install -m 0644 "$folder/penpal-analysis-gateway.service" "$unit_dir/$unit"
sudo install -D -m 0644 "$fixture/test.conf" "$drop_in"
sudo systemctl daemon-reload
sudo systemctl start "$unit"

wait_for_gateway() {
  previous_pid=$1
  for attempt in $(seq 1 30); do
    pid=$(sudo systemctl show -p MainPID --value "$unit")
    if [ "$pid" -gt 0 ] && [ "$pid" != "$previous_pid" ]; then
      address=$(sudo journalctl --no-pager -o cat -u "$unit" "_PID=$pid" |
        sed -n 's/^Analysis gateway listening on \(127\.0\.0\.1:[0-9][0-9]*\)$/\1/p')
      if [ -n "$address" ]; then
        printf '%s %s\n' "$pid" "$address"
        return
      fi
    fi
    sleep 1
  done
  printf '%s\n' 'The analysis service did not announce a loopback address.' >&2
  return 1
}

first=$(wait_for_gateway 0)
sudo systemctl kill --signal=SIGKILL --kill-whom=main "$unit"
restarted=$(wait_for_gateway "${first%% *}")
restarts=$(sudo systemctl show -p NRestarts --value "$unit")
test "$restarts" -ge 1
curl --silent --show-error --fail --max-time 32 --data-binary @- \
  --header 'Content-Type: application/json' --header "Authorization: Bearer $token" \
  "http://${restarted#* }/v1/run"
printf '%s\n' 'The systemd gateway restarted after a process failure and ran the verified worker image.' >&2
