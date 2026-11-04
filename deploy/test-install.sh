#!/bin/sh
# Test deploy/install.sh against a throwaway PREFIX. Run as root on Linux, e.g.
#   docker run --rm -v "$PWD":/repo -w /repo debian:stable-slim \
#     env SHOES_TARBALL=/path/shoes.tar.gz SHOES_ADMIN_TARBALL=/path/shoes-admin.tar.gz \
#     deploy/test-install.sh
# Inputs (env):
#   SHOES_TARBALL        pinned upstream shoes tarball (x86_64 or aarch64 musl)
#   SHOES_ADMIN_TARBALL  musl shoes-admin tarball containing a `shoes-admin` binary
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
INSTALL="$HERE/install.sh"
: "${SHOES_TARBALL:?set SHOES_TARBALL}"
: "${SHOES_ADMIN_TARBALL:?set SHOES_ADMIN_TARBALL}"

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

command -v useradd >/dev/null 2>&1 || command -v adduser >/dev/null 2>&1 || {
  apt-get update -qq >/dev/null && apt-get install -y -qq passwd >/dev/null; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
chmod 755 "$tmp" # the unprivileged shoes user must traverse it
P="$tmp/root"
mkdir -p "$P"

run_install() {
  PREFIX="$P" SHOES_TARBALL="$SHOES_TARBALL" SHOES_ADMIN_TARBALL="$SHOES_ADMIN_TARBALL" \
    SHOES_ADMIN_VERSION=0.0.0-test sh "$INSTALL" --no-systemd "$@"
}

# 1. fresh install
out=$(run_install --listen 127.0.0.1:8443 2>&1) || { echo "$out"; fail "install exited non-zero"; }
echo "$out"
[ -x "$P/usr/local/bin/shoes" ] || fail "shoes not executable"
[ -x "$P/usr/local/bin/shoes-admin" ] || fail "shoes-admin not executable"
ok "binaries executable"
data="$P/var/lib/shoes-admin"
[ "$(stat -c '%a' "$data")" = 700 ] || fail "data dir mode is $(stat -c '%a' "$data")"
[ "$(stat -c '%U' "$data")" = shoes ] || fail "data dir owner is $(stat -c '%U' "$data")"
ok "data dir 700 shoes"
[ "$(stat -c '%a' "$P/etc/shoes")" = 750 ] || fail "config dir mode"
case "$out" in *Password:*) ok "output has Password:" ;; *) fail "no Password: in output" ;; esac
[ -f "$P/etc/shoes/main.yaml" ] || fail "main.yaml missing"
ok "main.yaml exists"
unit="$P/etc/systemd/system/shoes-admin.service"
grep -q '^AmbientCapabilities=CAP_NET_BIND_SERVICE$' "$unit" || fail "unit lacks AmbientCapabilities"
cmp -s "$unit" "$HERE/shoes-admin.service" || fail "installed unit differs from deploy/shoes-admin.service"
ok "unit file matches"
[ "$(stat -c '%a' "$data/shoes-admin.toml")" = 600 ] || fail "toml mode"

# 2. upgrade keeps data
before=$(sha256sum "$data/shoes-admin.toml")
up=$(run_install --upgrade 2>&1) || { echo "$up"; fail "upgrade exited non-zero"; }
case "$up" in *Password:*) fail "upgrade re-ran init" ;; esac
[ "$before" = "$(sha256sum "$data/shoes-admin.toml")" ] || fail "toml changed by upgrade"
[ -x "$P/usr/local/bin/shoes-admin" ] || fail "binary missing after upgrade"
ok "upgrade keeps toml"

# 3. checksum mismatch
bad="$tmp/bad.tar.gz"
cp "$SHOES_TARBALL" "$bad"
printf 'x' >>"$bad"
set +e
bad_out=$(PREFIX="$tmp/bad" SHOES_TARBALL="$bad" SHOES_ADMIN_TARBALL="$SHOES_ADMIN_TARBALL" \
  SHOES_ADMIN_VERSION=0.0.0-test sh "$INSTALL" --no-systemd 2>&1)
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "corrupted tarball was accepted"
case "$bad_out" in *"checksum mismatch"*) ok "corrupted tarball rejected" ;; *) echo "$bad_out"; fail "no 'checksum mismatch'" ;; esac
[ ! -e "$tmp/bad/usr/local/bin/shoes" ] || fail "binary installed despite mismatch"

# 4. uninstall --purge
run_install --uninstall --purge >/dev/null 2>&1 || fail "uninstall exited non-zero"
left=$(find "$P" ! -type d)
[ -z "$left" ] || fail "files left after purge: $left"
[ -z "$(find "$P" -type d -empty -path "$P/var/lib/shoes-admin")" ] || fail "data dir left"
[ ! -e "$P/etc/shoes" ] || fail "config dir left"
ok "uninstall --purge leaves nothing"

# 5. unsupported architecture is refused (fake uname)
mkdir "$tmp/fakebin"
# shellcheck disable=SC2016
printf '#!/bin/sh\nif [ "${1:-}" = -m ]; then echo armv7l; else exec /usr/bin/uname "$@"; fi\n' >"$tmp/fakebin/uname"
chmod +x "$tmp/fakebin/uname"
set +e
arch_out=$(PATH="$tmp/fakebin:$PATH" PREFIX="$tmp/arch" sh "$INSTALL" --no-systemd 2>&1)
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "armv7l accepted"
case "$arch_out" in *"Unsupported architecture: armv7l (x86_64 and aarch64 only)"*) ok "unsupported arch refused" ;; *) fail "wrong arch message: $arch_out" ;; esac

echo "PASS: install.sh"
