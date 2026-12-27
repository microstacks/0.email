#!/bin/sh
set -eu
umask 077
for attempt in $(seq 1 30); do
  if [ -s /run/zero-stack/key ] && { [ "${ZERO_MODELS_ENABLED:-}" != 1 ] || [ -s /mail-model-key/key ]; }; then
    break
  fi
  sleep 1
done
node /opt/zero/worker-config.cjs
pnpm db:migrate
exec node /opt/zero/worker-runtime.cjs
