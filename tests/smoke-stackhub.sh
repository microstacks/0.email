#!/bin/sh
set -eu

origin=${1:-https://0-email-v01.microstacks.local}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM

request() {
  curl --noproxy '*' --max-time 15 -sS -D "$work/headers" -o "$work/body" -w '%{http_code}' "$@"
}

for attempt in $(seq 1 35); do
  [ "$(request "$origin/health" 2>/dev/null || true)" != 200 ] || break
  sleep 2
done

[ "$(request "$origin/health")" = 200 ]
jq -e '.message == "Zero Server is Up!"' "$work/body" >/dev/null
[ "$(request "$origin/login")" = 200 ]
[ "$(request "$origin/api/auth/get-session")" = 200 ]
jq -e '. == null or . == {}' "$work/body" >/dev/null

# The start response contains a one-time handoff. Check it without printing it.
[ "$(request "$origin/api/stack/login")" = 200 ]
grep -Fiq 'stackhub_attempt=' "$work/headers"
grep -Fiq 'Secure' "$work/headers"
grep -Fq '/api/auth/stack/local/start' "$work/body"
[ "$(request "$origin/login?state=not-a-real-attempt")" = 303 ]
grep -Eiq '^location: /login\?retry=1' "$work/headers"
[ "$(request "$origin/api/auth/stack-session")" = 302 ]
grep -Eiq '^location: /login' "$work/headers"
[ "$(request -X POST -H 'Origin: https://unrelated.example' "$origin/api/stack/gmail/start")" = 403 ]
[ "$(request -X POST -H "Origin: $origin" "$origin/api/stack/gmail/start")" = 303 ]
grep -Eiq '^location: /login' "$work/headers"
[ "$(request "$origin/google/complete?attempt=not-a-real-attempt")" = 303 ]
grep -Eiq '^location: /login' "$work/headers"
[ "$(request "$origin/zero-worker/health")" = 404 ]
if [ "${ZERO_SMOKE_MODELS:-0}" = 1 ]; then
  [ "$(request "$origin/models/connect")" = 303 ]
  grep -Eiq '^location: /login' "$work/headers"
  [ "$(request "$origin/login/complete")" = 303 ]
  grep -Eiq '^location: /login' "$work/headers"
  [ "$(request "$origin/v1/models")" = 404 ]
  [ "$(request "$origin/_models/local-ready")" = 404 ]
  printf '%s\n' 'PASS: Models setup is authenticated, and Models inference is private'
fi
printf '%s\n' 'PASS: trusted HTTPS, StackHub start, and authenticated-only Gmail routes'
