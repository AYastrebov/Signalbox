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

# Install from a copy with a matching .sha256 beside it, so every install
# below goes through install.sh's shoes-admin checksum check.
cp "$SHOES_ADMIN_TARBALL" "$tmp/admin.tar.gz"
SHOES_ADMIN_TARBALL="$tmp/admin.tar.gz"
(cd "$tmp" && sha256sum admin.tar.gz >admin.tar.gz.sha256)

# shoes' licence files as the tarball has them, next to its binary.
mkdir "$tmp/shoes-src"
tar -xzf "$SHOES_TARBALL" -C "$tmp/shoes-src"
lic_src=$(dirname "$(find "$tmp/shoes-src" -type f -name shoes | head -n1)")
[ -d "$lic_src/licenses" ] || fail "no licenses/ in $SHOES_TARBALL"

# check_licenses <prefix>: LICENSE, THIRD_PARTY_NOTICES.md and licenses/ are
# installed as the tarball has them, root-owned and not writable by others,
# and the marker records the directory.
check_licenses() {
  lic="$1/usr/local/share/licenses/shoes"
  [ -d "$lic" ] && [ ! -L "$lic" ] || fail "$lic missing"
  for f in LICENSE THIRD_PARTY_NOTICES.md; do
    cmp -s "$lic_src/$f" "$lic/$f" || fail "$lic/$f missing or differs from the tarball"
    [ "$(stat -c '%U %a' "$lic/$f")" = "root 644" ] || fail "$lic/$f is $(stat -c '%U %a' "$lic/$f")"
  done
  diff -r "$lic_src/licenses" "$lic/licenses" >/dev/null || fail "$lic/licenses differs from the tarball"
  [ -z "$(find "$lic" ! -user root)" ] || fail "licence files not root-owned: $(find "$lic" ! -user root)"
  [ -z "$(find "$lic" -perm /022)" ] || fail "licence files group/world-writable: $(find "$lic" -perm /022)"
  grep -qxF "licenses /usr/local/share/licenses/shoes" "$1/var/lib/shoes-admin-installer/installed" ||
    fail "marker lacks the licence directory"
}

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
case "$out" in *"skipping shoes-admin checksum"*) fail "shoes-admin checksum was skipped" ;; esac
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
# The installer's records live outside the shoes-owned data dir, root-owned.
mdir="$P/var/lib/shoes-admin-installer"
marker="$mdir/installed"
old_marker="$data/.installed-by-shoes-admin"
[ "$(stat -c '%U %a' "$mdir")" = "root 755" ] || fail "marker dir is $(stat -c '%U %a' "$mdir")"
[ "$(stat -c '%U %a' "$marker")" = "root 644" ] || fail "marker is $(stat -c '%U %a' "$marker")"
[ ! -e "$old_marker" ] || fail "marker written into the data dir"
for line in "user shoes" "dir /etc/shoes" "bin /usr/local/bin/shoes" \
  "bin /usr/local/bin/shoes-admin" "unit /etc/systemd/system/shoes-admin.service"; do
  grep -qxF "$line" "$marker" || fail "marker lacks '$line'"
done
ok "install marker lists what was created"
check_licenses "$P"
ok "licence files installed and recorded"

# 2. upgrade keeps data, and never writes through a symlink the shoes user
# planted at the old (data-dir) marker path
victim="$tmp/victim"
printf 'root secret\n' >"$victim"
chmod 600 "$victim"
ln -s "$victim" "$old_marker"
before=$(sha256sum "$data/shoes-admin.toml")
up=$(run_install --upgrade 2>&1) || { echo "$up"; fail "upgrade exited non-zero"; }
case "$up" in *Password:*) fail "upgrade re-ran init" ;; esac
[ "$before" = "$(sha256sum "$data/shoes-admin.toml")" ] || fail "toml changed by upgrade"
[ -x "$P/usr/local/bin/shoes-admin" ] || fail "binary missing after upgrade"
ok "upgrade keeps toml"
[ "$(cat "$victim")" = "root secret" ] || fail "upgrade wrote through the planted symlink"
[ "$(stat -c '%a' "$victim")" = 600 ] || fail "upgrade chmodded the symlink target to $(stat -c '%a' "$victim")"
[ ! -e "$old_marker" ] && [ ! -L "$old_marker" ] || fail "old marker path not cleaned up"
ok "planted marker symlink not followed"
check_licenses "$P"
ok "upgrade keeps the licence files"

# 2b. upgrading an install from before the licence files adds them, and an
# upgrade replaces the directory whole; a plain --uninstall removes them
O="$tmp/oldinstall"
mkdir -p "$O"
run_install_at "$O" --listen 127.0.0.1:8443 >/dev/null 2>&1 || fail "install for the licence upgrade failed"
o_marker="$O/var/lib/shoes-admin-installer/installed"
rm -rf "$O/usr/local/share/licenses"
grep -vxF "licenses /usr/local/share/licenses/shoes" "$o_marker" >"$tmp/o_marker" || true
cat "$tmp/o_marker" >"$o_marker"
up=$(run_install_at "$O" --upgrade 2>&1) || { echo "$up"; fail "upgrade from an install without licences failed"; }
check_licenses "$O"
printf 'stale\n' >"$O/usr/local/share/licenses/shoes/licenses/stale.txt"
run_install_at "$O" --upgrade >/dev/null 2>&1 || fail "second upgrade failed"
[ ! -e "$O/usr/local/share/licenses/shoes/licenses/stale.txt" ] || fail "upgrade kept a stale licence file"
check_licenses "$O"
ok "upgrade adds missing licence files and replaces old ones"
run_install_at "$O" --uninstall >/dev/null 2>&1 || fail "uninstall exited non-zero"
[ ! -e "$O/usr/local/share/licenses/shoes" ] || fail "uninstall kept the licence files"
[ -f "$O/var/lib/shoes-admin/shoes-admin.toml" ] || fail "uninstall without --purge removed the data"
run_install_at "$O" --uninstall --purge >/dev/null 2>&1 || fail "purge after uninstall failed"
[ -z "$(find "$O" ! -type d)" ] || fail "files left after purge: $(find "$O" ! -type d)"
ok "uninstall removes the licence files"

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
[ ! -e "$tmp/bad/usr/local/share/licenses/shoes" ] || fail "licences installed despite mismatch"

# 3b. a shoes-admin tarball whose .sha256 does not match is refused
cp "$SHOES_ADMIN_TARBALL" "$tmp/badsum.tar.gz"
echo "0000000000000000000000000000000000000000000000000000000000000000  badsum.tar.gz" \
  >"$tmp/badsum.tar.gz.sha256"
set +e
bad_out=$(PREFIX="$tmp/badsum" SHOES_TARBALL="$SHOES_TARBALL" SHOES_ADMIN_TARBALL="$tmp/badsum.tar.gz" \
  SHOES_ADMIN_VERSION=0.0.0-test sh "$INSTALL" --no-systemd 2>&1)
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "shoes-admin tarball with a wrong .sha256 was accepted"
case "$bad_out" in *"checksum mismatch for shoes-admin"*) ok "shoes-admin checksum mismatch rejected" ;; *) echo "$bad_out"; fail "no shoes-admin 'checksum mismatch'" ;; esac
[ ! -e "$tmp/badsum/usr/local/bin/shoes-admin" ] || fail "shoes-admin installed despite mismatch"

# 3c. a shoes-admin tarball (with a matching .sha256) holding an absolute
# path, a `..` path or a link out of the extract dir is refused before tar
# writes anything. GNU tar's -P keeps such names as they are.
ev="$tmp/evil-src"
mkdir -p "$ev/in"
tar -xzf "$SHOES_ADMIN_TARBALL" -C "$ev/in"
printf 'escaped\n' >"$ev/escape"
for kind in absolute dotdot link-abs link-dotdot; do
  t="$tmp/evil-$kind.tar.gz"
  case "$kind" in
    absolute) tar -czPf "$t" -C "$ev/in" shoes-admin "$ev/escape" ;;
    dotdot) tar -czPf "$t" -C "$ev/in" shoes-admin ../escape ;;
    link-abs)
      ln -s /etc "$ev/in/out"
      tar -czf "$t" -C "$ev/in" shoes-admin out
      rm "$ev/in/out"
      ;;
    link-dotdot)
      ln -s ../.. "$ev/in/out"
      tar -czf "$t" -C "$ev/in" shoes-admin out
      rm "$ev/in/out"
      ;;
  esac
  (cd "$tmp" && sha256sum "evil-$kind.tar.gz" >"evil-$kind.tar.gz.sha256")
  rm -f "$ev/escape"
  set +e
  ev_out=$(PREFIX="$tmp/evil-$kind" SHOES_TARBALL="$SHOES_TARBALL" SHOES_ADMIN_TARBALL="$t" \
    SHOES_ADMIN_VERSION=0.0.0-test sh "$INSTALL" --no-systemd 2>&1)
  rc=$?
  set -e
  [ "$rc" -ne 0 ] || fail "shoes-admin tarball with a $kind entry was accepted"
  case "$ev_out" in *"refusing to extract it"*) ;; *) echo "$ev_out"; fail "wrong $kind refusal message" ;; esac
  [ ! -e "$ev/escape" ] || fail "$kind entry was extracted"
  [ ! -e "$tmp/evil-$kind/usr/local/bin/shoes-admin" ] || fail "installed despite a $kind entry"
  printf 'escaped\n' >"$ev/escape"
  ok "shoes-admin tarball refused: $kind entry"
done

# 4. uninstall --purge
run_install --uninstall --purge >/dev/null 2>&1 || fail "uninstall exited non-zero"
left=$(find "$P" ! -type d)
[ -z "$left" ] || fail "files left after purge: $left"
[ -z "$(find "$P" -type d -empty -path "$P/var/lib/shoes-admin")" ] || fail "data dir left"
[ ! -e "$P/etc/shoes" ] || fail "config dir left"
[ ! -e "$P/usr/local/share/licenses/shoes" ] || fail "licence dir left"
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
! grep -qxF "user shoes" "$U/var/lib/shoes-admin-installer/installed" || fail "marker claims the existing user"
run_install_at "$U" --uninstall --purge >/dev/null 2>&1 || fail "purge with existing user failed"
id shoes >/dev/null 2>&1 || fail "purge removed a user it did not create"
[ -z "$(find "$U" ! -type d)" ] || fail "files left after purge: $(find "$U" ! -type d)"
userdel shoes
ok "purge keeps a pre-existing shoes user"

# 4j. an existing shoes group (no user) is used, not a reason to fail, and
# --purge leaves it as it was
groupadd --system shoes
gid=$(getent group shoes | cut -d: -f3)
G="$tmp/group"
mkdir -p "$G"
out=$(run_install_at "$G" --listen 127.0.0.1:8443 2>&1) || { echo "$out"; fail "install with an existing shoes group failed"; }
[ "$(id -g shoes)" = "$gid" ] || fail "shoes user's group is $(id -g shoes), want the existing $gid"
grep -qxF "user shoes" "$G/var/lib/shoes-admin-installer/installed" || fail "marker lacks 'user shoes'"
grep -qxF "group shoes kept" "$G/var/lib/shoes-admin-installer/installed" || fail "marker lacks 'group shoes kept'"
run_install_at "$G" --uninstall --purge >/dev/null 2>&1 || fail "purge with an existing group failed"
! id shoes >/dev/null 2>&1 || fail "purge kept the shoes user it created"
[ "$(getent group shoes | cut -d: -f3)" = "$gid" ] || fail "purge removed or changed the existing shoes group"
groupdel shoes
ok "existing shoes group used and kept"

# 4f. existing shoes-admin binary / unit that are not ours are refused and kept
for what in bin unit; do
  F="$tmp/foreign-$what"
  case "$what" in
    bin) path="$F/usr/local/bin/shoes-admin" name=/usr/local/bin/shoes-admin ;;
    unit) path="$F/etc/systemd/system/shoes-admin.service" name=/etc/systemd/system/shoes-admin.service ;;
  esac
  mkdir -p "$(dirname "$path")"
  printf 'operator %s\n' "$what" >"$path"
  set +e
  f_out=$(run_install_at "$F" 2>&1)
  rc=$?
  set -e
  [ "$rc" -ne 0 ] || fail "existing $name was overwritten"
  case "$f_out" in *"$name already exists and was not installed by shoes-admin"*) ;; *) echo "$f_out"; fail "wrong $what refusal message" ;; esac
  [ "$(cat "$path")" = "operator $what" ] || fail "operator $name changed"
  [ -z "$(find "$F" ! -type d ! -path "$path")" ] || fail "wrote files despite refusal: $(find "$F" ! -type d)"
  ok "existing $name refused and kept"
done

# 4i. an existing licence directory that is not ours is refused and kept
F="$tmp/foreign-lic"
mkdir -p "$F/usr/local/share/licenses/shoes"
printf 'operator licence\n' >"$F/usr/local/share/licenses/shoes/LICENSE"
set +e
f_out=$(run_install_at "$F" 2>&1)
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "existing licence directory was taken over"
case "$f_out" in *"/usr/local/share/licenses/shoes already exists and was not installed by shoes-admin"*) ;; *) echo "$f_out"; fail "wrong licence refusal message" ;; esac
[ "$(cat "$F/usr/local/share/licenses/shoes/LICENSE")" = "operator licence" ] || fail "operator LICENSE changed"
[ -z "$(find "$F" ! -type d ! -path "$F/usr/local/share/licenses/shoes/LICENSE")" ] || fail "wrote files despite refusal: $(find "$F" ! -type d)"
ok "existing licence directory refused and kept"

# 4g. a marker left in the data dir by an older installer is migrated once
M="$tmp/migrate"
mkdir -p "$M"
run_install_at "$M" --listen 127.0.0.1:8443 >/dev/null 2>&1 || fail "install for migration failed"
m_old="$M/var/lib/shoes-admin/.installed-by-shoes-admin"
mv "$M/var/lib/shoes-admin-installer/installed" "$m_old"
rmdir "$M/var/lib/shoes-admin-installer"
chown shoes:shoes "$m_old"
run_install_at "$M" --upgrade >/dev/null 2>&1 || fail "upgrade with an old marker failed"
[ ! -e "$m_old" ] || fail "old marker kept after migration"
grep -qxF "user shoes" "$M/var/lib/shoes-admin-installer/installed" || fail "migration lost 'user shoes'"
run_install_at "$M" --uninstall --purge >/dev/null 2>&1 || fail "purge after migration failed"
[ -z "$(find "$M" ! -type d)" ] || fail "files left after purge: $(find "$M" ! -type d)"
! id shoes >/dev/null 2>&1 || fail "purge after migration kept the shoes user"
ok "old data-dir marker migrated"

# 4h. a symlinked marker is refused, not followed
L="$tmp/linked"
mkdir -p "$L"
run_install_at "$L" --listen 127.0.0.1:8443 >/dev/null 2>&1 || fail "install for symlink test failed"
l_marker="$L/var/lib/shoes-admin-installer/installed"
cp "$l_marker" "$tmp/real-marker"
rm "$l_marker"
ln -s "$tmp/real-marker" "$l_marker"
before=$(cat "$tmp/real-marker")
set +e
l_out=$(run_install_at "$L" --upgrade 2>&1)
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "symlinked marker accepted"
case "$l_out" in *"is a symlink"*) ;; *) echo "$l_out"; fail "wrong symlinked-marker message" ;; esac
[ "$before" = "$(cat "$tmp/real-marker")" ] || fail "symlink target changed"
rm "$l_marker"
mv "$tmp/real-marker" "$l_marker"
run_install_at "$L" --uninstall --purge >/dev/null 2>&1 || fail "purge for symlink test failed"
ok "symlinked marker refused"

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

# 6. a TERM while the installer works removes its temp dir and exits 143
# (dash runs no EXIT trap when a signal kills it). A fake tar signals that
# the installer has reached extraction, then holds it there for a moment.
mkdir "$tmp/sigbin" "$tmp/sigtmp"
chmod 1777 "$tmp/sigtmp"
real_tar=$(command -v tar)
printf '#!/bin/sh\ntouch "%s/ready"\nsleep 2\nexec "%s" "$@"\n' "$tmp" "$real_tar" >"$tmp/sigbin/tar"
chmod +x "$tmp/sigbin/tar"
PATH="$tmp/sigbin:$PATH" TMPDIR="$tmp/sigtmp" PREFIX="$tmp/sig" SHOES_TARBALL="$SHOES_TARBALL" \
  SHOES_ADMIN_TARBALL="$SHOES_ADMIN_TARBALL" SHOES_ADMIN_VERSION=0.0.0-test \
  sh "$INSTALL" --no-systemd >"$tmp/sig.log" 2>&1 &
sig_pid=$!
i=0
while [ ! -e "$tmp/ready" ]; do
  i=$((i + 1))
  [ "$i" -le 100 ] || { kill "$sig_pid" 2>/dev/null; cat "$tmp/sig.log"; fail "installer never reached tar"; }
  sleep 0.1
done
kill -TERM "$sig_pid"
set +e
wait "$sig_pid"
rc=$?
set -e
[ "$rc" = 143 ] || { cat "$tmp/sig.log"; fail "TERM exit status is $rc, want 143"; }
[ -z "$(ls -A "$tmp/sigtmp")" ] || fail "temp dir left after TERM: $(ls -A "$tmp/sigtmp")"
[ ! -e "$tmp/sig/usr/local/bin/shoes" ] || fail "installed despite TERM"
ok "TERM cleans up and exits 143"

# 7. with systemd (a fake systemctl that logs its calls): a plain re-install
# over a running service restarts it only when a binary changed, and
# --listen over an existing config warns instead of being dropped silently
R="$tmp/rerun"
mkdir -p "$R" "$tmp/sysbin"
# shellcheck disable=SC2016
printf '#!/bin/sh\necho "$*" >>"%s/systemctl.log"\n[ "$1" != is-active ] || exit "$(cat "%s/active")"\n' \
  "$tmp" "$tmp" >"$tmp/sysbin/systemctl"
chmod +x "$tmp/sysbin/systemctl"
run_sys() { # admin-tarball [args...]
  sys_tgz=$1
  shift
  : >"$tmp/systemctl.log"
  PATH="$tmp/sysbin:$PATH" PREFIX="$R" SHOES_TARBALL="$SHOES_TARBALL" SHOES_ADMIN_TARBALL="$sys_tgz" \
    SHOES_ADMIN_VERSION=0.0.0-test sh "$INSTALL" "$@"
}
# A second shoes-admin tarball with a different binary.
mkdir "$tmp/admin2"
tar -xzf "$SHOES_ADMIN_TARBALL" -C "$tmp/admin2"
printf '\n' >>"$tmp/admin2/shoes-admin"
tar -czf "$tmp/admin2.tar.gz" -C "$tmp/admin2" shoes-admin
(cd "$tmp" && sha256sum admin2.tar.gz >admin2.tar.gz.sha256)

echo 3 >"$tmp/active"
out=$(run_sys "$SHOES_ADMIN_TARBALL" --listen 127.0.0.1:8443 2>&1) || { echo "$out"; fail "systemd install failed"; }
grep -qx 'enable --now shoes-admin' "$tmp/systemctl.log" || { cat "$tmp/systemctl.log"; fail "first install did not enable --now"; }
! grep -q '^restart' "$tmp/systemctl.log" || fail "first install restarted the service"
toml_before=$(sha256sum "$R/var/lib/shoes-admin/shoes-admin.toml")

echo 0 >"$tmp/active"
out=$(run_sys "$SHOES_ADMIN_TARBALL" --listen 127.0.0.1:9443 2>&1) || { echo "$out"; fail "same-binary re-install failed"; }
! grep -q '^restart' "$tmp/systemctl.log" || fail "re-install with the same binaries restarted the service"
case "$out" in *"--listen 127.0.0.1:9443 is ignored"*) ;; *) echo "$out"; fail "no warning for an ignored --listen" ;; esac
[ "$toml_before" = "$(sha256sum "$R/var/lib/shoes-admin/shoes-admin.toml")" ] || fail "re-install changed the toml"
ok "re-install with the same binaries does not restart; --listen warns"

out=$(run_sys "$tmp/admin2.tar.gz" 2>&1) || { echo "$out"; fail "new-binary re-install failed"; }
grep -qx 'restart shoes-admin' "$tmp/systemctl.log" || { cat "$tmp/systemctl.log"; fail "re-install with a new binary did not restart"; }
cmp -s "$R/usr/local/bin/shoes-admin" "$tmp/admin2/shoes-admin" || fail "new binary not installed"
ok "re-install with a new binary restarts the running service"

out=$(run_sys "$SHOES_ADMIN_TARBALL" --upgrade --listen 127.0.0.1:9443 2>&1) || { echo "$out"; fail "upgrade failed"; }
case "$out" in *"--listen 127.0.0.1:9443 is ignored"*) ;; *) echo "$out"; fail "no warning for --upgrade --listen" ;; esac
[ "$toml_before" = "$(sha256sum "$R/var/lib/shoes-admin/shoes-admin.toml")" ] || fail "upgrade changed the toml"
ok "--upgrade --listen warns and keeps the toml"
run_sys "$SHOES_ADMIN_TARBALL" --uninstall --purge >/dev/null 2>&1 || fail "purge after the systemd test failed"

echo "PASS: install.sh"
