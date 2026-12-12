#!/bin/sh
set -eu

# One request per container. The request arrives through standard input.
image=${1:?Pass the verified PenPal analysis image as the first argument.}
exec docker run --pull=never --rm -i --network=none --read-only --ipc=none --log-driver=none \
  --user=65532:65532 --cap-drop=ALL --security-opt=no-new-privileges \
  --cpus=1 --memory=512m --memory-swap=512m --pids-limit=16 -- "$image"
