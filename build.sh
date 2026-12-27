#!/bin/sh
set -eu

: "${ZERO_ORIGIN:?Set the public app origin, e.g. https://0-email-v01.microstacks.local}"
revision=3136e8604ad0818a0b3df32f217e9eaaab2dae68
models_revision=037ea0626535dc723f9982f3924bb5959faccec8
api_tag=v0.1-stackhub-v9
web_tag=v0.1-stackhub-v8
models_tag=v0.1-sso-v1
cd "$(dirname "$0")"
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
checkout() {
  git init -q "$1"
  git -C "$1" fetch --depth 1 "$2" "$3"
  git -C "$1" checkout -q --detach FETCH_HEAD
}
upstream=${1:-$temp/upstream}
models=${2:-$temp/models}
if [ "$#" -lt 1 ]; then checkout "$upstream" https://github.com/Mail-0/Zero.git "$revision"; fi
if [ "$#" -lt 2 ]; then checkout "$models" https://github.com/Stackhub-cloud/models.git "$models_revision"; fi
[ "$(git -C "$upstream" rev-parse HEAD)" = "$revision" ] || {
  printf 'Expected upstream revision %s\n' "$revision" >&2
  exit 1
}
[ -z "$(git -C "$upstream" status --porcelain --untracked-files=all --ignored)" ] || {
  printf 'The upstream build tree must be clean, including ignored files.\n' >&2
  exit 1
}
[ "$(git -C "$models" rev-parse HEAD)" = "$models_revision" ] && git -C "$models" diff --quiet HEAD || {
  printf 'Use a clean Models checkout at %s\n' "$models_revision" >&2
  exit 1
}
for target in api web models; do
  source_revision=$revision
  case "$target" in
    api) tag=$api_tag ;;
    web) tag=$web_tag ;;
    models) tag=$models_tag; source_revision=$models_revision ;;
  esac
  docker buildx build --load --build-context "upstream=$upstream" \
    --build-context "models-source=$models" \
    --build-arg "ZERO_ORIGIN=$ZERO_ORIGIN" --target "$target" \
    --label "org.opencontainers.image.revision=$source_revision" -t "zero-$target:$tag" .
done
