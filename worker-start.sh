#!/bin/sh
set -eu
umask 077
node /opt/zero/worker-config.cjs
pnpm db:migrate
exec pnpm exec wrangler dev --config .microstacks-wrangler.json \
  --local --ip 0.0.0.0 --port 8787 --persist-to /var/lib/zero \
  --show-interactive-dev-session=false
