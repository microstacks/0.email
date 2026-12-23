#!/bin/sh
set -eu

name=${STACK_NAME:-zero}
: "${ZERO_ORIGIN:?Set the same public origin used to build the web image}"
: "${POSTGRES_PASSWORD:?Use a random hex password}"
: "${REDIS_TOKEN:?Set a random Redis HTTP token}"
: "${BETTER_AUTH_SECRET:?Set a random auth secret}"
: "${JWT_SECRET:?Set an independent random JWT secret}"
: "${GOOGLE_CLIENT_ID:?Set your Google OAuth client ID}"
: "${GOOGLE_CLIENT_SECRET:?Set your Google OAuth client secret}"
case "$POSTGRES_PASSWORD" in
  *[!a-fA-F0-9]*) printf 'POSTGRES_PASSWORD must be hexadecimal.\n' >&2; exit 1 ;;
esac
case "$name" in
  *[!a-z0-9-]*) printf 'STACK_NAME accepts lowercase letters, numbers and hyphens.\n' >&2; exit 1 ;;
esac

cd "$(dirname "$0")"
router=$(base64 < Caddyfile | tr -d '\r\n')
stack map --env "ZERO_CADDYFILE=$router" caddy:2 "$name" -- sh -ec \
  'printf "%s" "$ZERO_CADDYFILE" | base64 -d > /tmp/Zero.Caddyfile; exec caddy run --adapter caddyfile --config /tmp/Zero.Caddyfile'
stack mount --http-port 3000 --mask 80/tcp --mask 443/tcp --mask 443/udp --mask 2019/tcp \
  "${ZERO_WEB_IMAGE:-zero-web:4b642df}" "$name/"

set -- --env "ZERO_ORIGIN=$ZERO_ORIGIN" \
  --env "DATABASE_URL=postgresql://zero:$POSTGRES_PASSWORD@127.0.0.1:5432/zerodotemail" \
  --env REDIS_URL=http://127.0.0.1:8079 --env "REDIS_TOKEN=$REDIS_TOKEN" \
  --env "BETTER_AUTH_SECRET=$BETTER_AUTH_SECRET" --env "JWT_SECRET=$JWT_SECRET" \
  --env "GOOGLE_CLIENT_ID=$GOOGLE_CLIENT_ID" --env "GOOGLE_CLIENT_SECRET=$GOOGLE_CLIENT_SECRET"
for key in AUTUMN_SECRET_KEY RESEND_API_KEY OPENROUTER_API_KEY KEIKI_API_KEY KEIKI_AGENT_ID KEIKI_WEBHOOK_SECRET; do
  value=$(printenv "$key" || :)
  if [ -n "$value" ]; then set -- "$@" --env "$key=$value"; fi
done
stack mount --http-port 8787 --require 127.0.0.1:5432 --require 127.0.0.1:8079 \
  --volume "$name-worker:/var/lib/zero" "$@" \
  "${ZERO_API_IMAGE:-zero-api:4b642df}" "$name/zero-worker"

stack import --endpoint 5432/tcp --volume "$name-postgres:/var/lib/postgresql/data" \
  --env POSTGRES_USER=zero --env POSTGRES_DB=zerodotemail \
  --env "POSTGRES_PASSWORD=$POSTGRES_PASSWORD" postgres:17-alpine "$name/zero-worker/postgres"

stack import --mask 80/tcp --endpoint 8079/tcp --require 127.0.0.1:6379 \
  --env SRH_PORT=8079 --env SRH_MODE=env --env "SRH_TOKEN=$REDIS_TOKEN" \
  --env SRH_CONNECTION_STRING=redis://127.0.0.1:6379 \
  hiett/serverless-redis-http:latest "$name/zero-worker/redis-http"
stack import --endpoint 6379/tcp --volume "$name-valkey:/data" \
  valkey/valkey:8.0-alpine "$name/zero-worker/redis-http/valkey" -- valkey-server --appendonly yes

stack ls -r "$name"
