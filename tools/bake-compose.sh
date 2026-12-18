#!/bin/sh
# Write the Compose files a release ships: compose.yaml pinned to the release
# (SIGNALBOX_VERSION still overrides it), the overlays, the Caddyfile and
# env.example.
#
#   tools/bake-compose.sh <version> <outdir>
set -eu

[ $# -eq 2 ] || { echo "usage: $0 <version> <outdir>" >&2; exit 2; }
version=$1 outdir=$2
case "$version" in v* | "") echo "version must be non-empty and without a leading v: $version" >&2; exit 2 ;; esac
deploy=$(cd "$(dirname "$0")/../deploy" && pwd)

mkdir -p "$outdir"
sed "s|{SIGNALBOX_VERSION:-latest}|{SIGNALBOX_VERSION:-${version}}|" "$deploy/compose.yaml" >"$outdir/compose.yaml"
grep -qF "{SIGNALBOX_VERSION:-${version}}" "$outdir/compose.yaml" || {
  echo "deploy/compose.yaml has no {SIGNALBOX_VERSION:-latest} to pin" >&2
  exit 1
}
cp "$deploy/compose.bridge.yaml" "$deploy/compose.caddy.yaml" "$deploy/Caddyfile" "$deploy/env.example" "$outdir/"
