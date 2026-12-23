#!/bin/sh
set -eu

: "${ZERO_ORIGIN:?Set the public app origin, e.g. http://zero.microstacks.local}"
revision=4b642dfd9890a1fdcb1b98a177fe74ca3142c445
tag=4b642df
cd "$(dirname "$0")"
if [ "$#" -eq 1 ]; then
  upstream=$1
else
  upstream=$(mktemp -d)
  trap 'rm -rf -- "$upstream"' EXIT
  git -C "$upstream" init -q
  git -C "$upstream" fetch --depth 1 https://github.com/Mail-0/Zero.git "$revision"
  git -C "$upstream" checkout -q --detach FETCH_HEAD
fi
[ "$(git -C "$upstream" rev-parse HEAD)" = "$revision" ] || {
  printf 'Expected upstream revision %s\n' "$revision" >&2
  exit 1
}
[ -z "$(git -C "$upstream" status --porcelain --untracked-files=all --ignored)" ] || {
  printf 'The upstream build tree must be clean, including ignored files.\n' >&2
  exit 1
}
docker build --build-context "upstream=$upstream" --target web \
  --build-arg "ZERO_ORIGIN=$ZERO_ORIGIN" -t "zero-web:$tag" .
docker build --build-context "upstream=$upstream" --target api -t "zero-api:$tag" .
