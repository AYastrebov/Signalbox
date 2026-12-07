#!/bin/sh
# shellcheck disable=SC2154 # pins are sourced from the pins file
# Bake the pins and release version into deploy/install.sh.
#
#   tools/bake-install.sh <version> <pins-file> <in> <out>
# Replaces the @SHOES_REPO@, @SHOES_VERSION@, @SHOES_SHA256_*@ and @SHOES_ADMIN_VERSION@
# placeholders; fails if the result still contains any @NAME@ sentinel.
set -eu

[ $# -eq 4 ] || { echo "usage: $0 <version> <pins-file> <in> <out>" >&2; exit 2; }
version=$1 pins=$2 in=$3 out=$4
case "$version" in v* | "") echo "version must be non-empty and without a leading v: $version" >&2; exit 2 ;; esac
[ -f "$pins" ] || { echo "no such pins file: $pins" >&2; exit 2; }
[ -f "$in" ] || { echo "no such input: $in" >&2; exit 2; }

# shellcheck disable=SC1090
. "$pins"
for v in SHOES_REPO SHOES_VERSION SHOES_SHA256_x86_64_unknown_linux_musl SHOES_SHA256_aarch64_unknown_linux_musl; do
  eval "val=\${$v:-}"
  [ -n "$val" ] || { echo "$pins does not define $v" >&2; exit 1; }
done

sed \
  -e "s|@SHOES_REPO@|${SHOES_REPO}|g" \
  -e "s|@SHOES_VERSION@|${SHOES_VERSION}|g" \
  -e "s|@SHOES_SHA256_x86_64_unknown_linux_musl@|${SHOES_SHA256_x86_64_unknown_linux_musl}|g" \
  -e "s|@SHOES_SHA256_aarch64_unknown_linux_musl@|${SHOES_SHA256_aarch64_unknown_linux_musl}|g" \
  -e "s|@SHOES_ADMIN_VERSION@|${version}|g" \
  "$in" >"$out"
chmod 0755 "$out"

if grep -nE '@[A-Za-z0-9_]+@' "$out"; then
  echo "unreplaced placeholders remain in $out" >&2
  exit 1
fi
