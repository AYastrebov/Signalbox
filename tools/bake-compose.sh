#!/bin/sh
# Write the Compose files a release ships: compose.yaml pinned to the release
# (SHOES_ADMIN_VERSION still overrides it), compose.bridge.yaml and env.example.
#
#   tools/bake-compose.sh <version> <outdir>
set -eu

[ $# -eq 2 ] || { echo "usage: $0 <version> <outdir>" >&2; exit 2; }
version=$1 outdir=$2
case "$version" in v* | "") echo "version must be non-empty and without a leading v: $version" >&2; exit 2 ;; esac
deploy=$(cd "$(dirname "$0")/../deploy" && pwd)

mkdir -p "$outdir"
sed "s|{SHOES_ADMIN_VERSION:-latest}|{SHOES_ADMIN_VERSION:-${version}}|" "$deploy/compose.yaml" >"$outdir/compose.yaml"
grep -qF "{SHOES_ADMIN_VERSION:-${version}}" "$outdir/compose.yaml" || {
  echo "deploy/compose.yaml has no {SHOES_ADMIN_VERSION:-latest} to pin" >&2
  exit 1
}
cp "$deploy/compose.bridge.yaml" "$deploy/env.example" "$outdir/"
