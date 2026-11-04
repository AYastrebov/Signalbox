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

# run_install_at <prefix> [args...]
run_install_at() {
  prefix=$1
  shift
  PREFIX="$prefix" SHOES_TARBALL="$SHOES_TARBALL" SHOES_ADMIN_TARBALL="$SHOES_ADMIN_TARBALL" \
    SHOES_ADMIN_VERSION=0.0.0-test sh "$INSTALL" --no-systemd "$@"
}

run_install() { run_install_at "$P" "$@"; }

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
marker="$data/.installed-by-shoes-admin"
for line in "user shoes" "dir /etc/shoes" "bin /usr/local/bin/shoes" \
  "bin /usr/local/bin/shoes-admin" "unit /etc/systemd/system/shoes-admin.service"; do
  grep -qxF "$line" "$marker" || fail "marker lacks '$line'"
done
ok "install marker lists what was created"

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
! id shoes >/dev/null 2>&1 || fail "purge kept the shoes user it created"
ok "uninstall --purge leaves nothing"

# 4b. a non-empty /etc/shoes that is not ours is refused and left alone
E="$tmp/existing"
mkdir -p "$E/etc/shoes"
printf 'operator: config\n' >"$E/etc/shoes/main.yaml"
set +e
ex_out=$(run_install_at "$E" 2>&1)
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "existing /etc/shoes was taken over"
case "$ex_out" in *"/etc/shoes already exists; refusing to take it over"*) ;; *) echo "$ex_out"; fail "wrong refusal message" ;; esac
[ "$(cat "$E/etc/shoes/main.yaml")" = "operator: config" ] || fail "operator main.yaml changed"
[ "$(stat -c '%U' "$E/etc/shoes")" = root ] || fail "operator /etc/shoes re-owned"
[ ! -e "$E/usr/local/bin/shoes-admin" ] || fail "installed despite refusal"
ok "existing /etc/shoes refused and untouched"

# 4c. an existing /usr/local/bin/shoes that is not ours is refused and kept
B="$tmp/bin"
mkdir -p "$B/usr/local/bin"
printf '#!/bin/sh\necho operator shoes\n' >"$B/usr/local/bin/shoes"
set +e
bin_out=$(run_install_at "$B" 2>&1)
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "existing shoes binary was overwritten"
case "$bin_out" in *"/usr/local/bin/shoes already exists and was not installed by shoes-admin"*) ;; *) echo "$bin_out"; fail "wrong binary refusal message" ;; esac
grep -q "operator shoes" "$B/usr/local/bin/shoes" || fail "operator shoes binary changed"
ok "existing shoes binary refused and kept"

# 4d. a pre-existing shoes user survives --purge
useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin shoes
U="$tmp/user"
mkdir -p "$U"
out=$(run_install_at "$U" --listen 127.0.0.1:8443 2>&1) || { echo "$out"; fail "install with existing user failed"; }
! grep -qxF "user shoes" "$U/var/lib/shoes-admin/.installed-by-shoes-admin" || fail "marker claims the existing user"
run_install_at "$U" --uninstall --purge >/dev/null 2>&1 || fail "purge with existing user failed"
id shoes >/dev/null 2>&1 || fail "purge removed a user it did not create"
[ -z "$(find "$U" ! -type d)" ] || fail "files left after purge: $(find "$U" ! -type d)"
userdel shoes
ok "purge keeps a pre-existing shoes user"

# 4e. piped (curl | sh): --help works and an unbaked script never sources a
# shoes-pins.env from the caller's directory
C="$tmp/cwd"
mkdir -p "$C"
printf 'touch "%s/pwned"\n' "$C" >"$C/shoes-pins.env"
help_out=$(cd "$C" && sh -s -- --help <"$INSTALL" 2>&1) || fail "piped --help failed"
case "$help_out" in *"install.sh [--upgrade | --uninstall [--purge]]"*) ;; *) echo "$help_out"; fail "piped --help prints no usage" ;; esac
set +e
pipe_out=$(cd "$C" && PREFIX="$tmp/piped" sh -s -- --no-systemd <"$INSTALL" 2>&1)
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "unbaked piped script ran"
[ ! -e "$C/pwned" ] || fail "piped script sourced ./shoes-pins.env"
case "$pipe_out" in *"not baked in"*) ;; *) echo "$pipe_out"; fail "wrong unbaked message" ;; esac
ok "piped script is safe"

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
