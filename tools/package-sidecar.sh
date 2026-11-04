#!/bin/sh
# Package a built shoes-admin binary the way deploy/install.sh expects it:
#   <outdir>/shoes-admin-<version>-<arch>-unknown-linux-musl.tar.gz   (contains `shoes-admin`)
#   <outdir>/<same>.sha256                                            (sha256sum format)
#
#   tools/package-sidecar.sh <version> <arch> <binary> <outdir>
# <version> has no leading "v"; <arch> is x86_64 or aarch64.
set -eu

[ $# -eq 4 ] || { echo "usage: $0 <version> <x86_64|aarch64> <binary> <outdir>" >&2; exit 2; }
version=$1 arch=$2 binary=$3 outdir=$4

case "$arch" in x86_64 | aarch64) ;; *) echo "bad arch: $arch" >&2; exit 2 ;; esac
case "$version" in v* | "") echo "version must be non-empty and without a leading v: $version" >&2; exit 2 ;; esac
[ -f "$binary" ] || { echo "no such binary: $binary" >&2; exit 2; }

mkdir -p "$outdir"
name="shoes-admin-${version}-${arch}-unknown-linux-musl.tar.gz"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
install -m 0755 "$binary" "$stage/shoes-admin"
tar -czf "$outdir/$name" -C "$stage" shoes-admin

cd "$outdir"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$name" >"$name.sha256"
else
  shasum -a 256 "$name" >"$name.sha256"
fi
echo "$outdir/$name"
echo "$outdir/$name.sha256"
