#!/bin/sh
# Bare-metal installer for the shoes-admin sidecar (panel hub + shoes supervisor).
#
#   install.sh [--upgrade | --uninstall [--purge]] [--listen ADDR] [--no-systemd]
#
# Installs shoes and shoes-admin to /usr/local/bin (with shoes' licence files
# in /usr/local/share/licenses/shoes), creates the `shoes` system user,
# initialises the config (printing the panel URL and one-time admin password)
# and enables the shoes-admin systemd unit.
#
# Environment overrides (used by deploy/test-install.sh):
#   SHOES_TARBALL, SHOES_ADMIN_TARBALL  local tarballs instead of downloads
#   PREFIX                              install root (default /)
#   SHOES_ADMIN_VERSION                 release to download (default: baked in)
#
# Baking: the release step replaces the placeholder lines below (SHOES_REPO,
# SHOES_VERSION, SHOES_SHA256_*, BAKED_ADMIN_VERSION) with the values from deploy/shoes-pins.env
# and the release version. While they are still placeholders (a repo checkout),
# the script sources deploy/shoes-pins.env when it sits next to the script.
#
# Everything runs from main(), called on the last line, so a truncated
# download (curl | sh) only defines functions and runs nothing.
#
# The installer records what it created in
# /var/lib/shoes-admin-installer/installed (`user shoes`, `dir /etc/shoes`,
# `bin /usr/local/bin/...`, `licenses /usr/local/share/licenses/shoes`,
# `unit ...`; `group shoes kept` when the user joined an existing group), and --uninstall / --purge remove only what that marker lists.
# The marker and its directory are root-owned, outside anything the shoes user
# can write, and never followed through a symlink.
set -eu

SHOES_REPO="@SHOES_REPO@"
SHOES_VERSION="@SHOES_VERSION@"
# shellcheck disable=SC2034 # read via eval below
SHOES_SHA256_x86_64_unknown_linux_musl="@SHOES_SHA256_x86_64_unknown_linux_musl@"
# shellcheck disable=SC2034
SHOES_SHA256_aarch64_unknown_linux_musl="@SHOES_SHA256_aarch64_unknown_linux_musl@"
BAKED_ADMIN_VERSION="@SHOES_ADMIN_VERSION@"

SHOES_ADMIN_REPO="AYastrebov/shoes-panel"
SVC_USER=shoes

die() { echo "install.sh: $*" >&2; exit 1; }
say() { echo "==> $*"; }
warn() { echo "install.sh: warning: $*" >&2; }

usage() {
  cat <<'USAGE_EOF'
Bare-metal installer for the shoes-admin sidecar (panel hub + shoes supervisor).

  install.sh [--upgrade | --uninstall [--purge]] [--listen ADDR] [--no-systemd]

  --upgrade      replace the binaries and unit, keep data and config
  --uninstall    remove the service and the binaries this script installed
  --purge        with --uninstall: also delete the data, the config files it
                 wrote and the shoes user if this script created it
  --listen ADDR  panel listen address for the first install (default
                 0.0.0.0:8443); ignored, with a warning, once a config exists
  --no-systemd   install the unit but do not enable or start it
USAGE_EOF
}

# --- install marker ----------------------------------------------------------
# Only fixed, known lines are ever looked up, so the marker can never point
# the uninstaller at an arbitrary path.
#
# $MARKER lives in a root-owned directory the service cannot write. Older
# installers kept it in the shoes-owned data dir ($OLD_MARKER); that file is
# only ever read (never written or chmodded) and only when it is a plain file.
KNOWN_LINES="user shoes
group shoes kept
dir /etc/shoes
bin /usr/local/bin/shoes
bin /usr/local/bin/shoes-admin
licenses /usr/local/share/licenses/shoes
unit /etc/systemd/system/shoes-admin.service"

# shoes' licence files (LICENSE, THIRD_PARTY_NOTICES.md, licenses/), which its
# releases ask distributors to keep with the binary. The directory is recorded
# as one marker line and replaced whole, so the marker never names the files
# inside it.
LIC_LINE="licenses /usr/local/share/licenses/shoes"

owner_uid() { stat -c '%u' "$1"; }
mode_of() { stat -c '%a' "$1"; }

# Refuse a marker path that is a symlink, not root-owned, or writable by others.
check_root_path() { # path kind
  if [ -L "$1" ]; then die "$1 is a symlink; refusing to use it"; fi
  [ -e "$1" ] || return 0
  case "$2" in
    dir) [ -d "$1" ] || die "$1 is not a directory; refusing to use it" ;;
    file) [ -f "$1" ] || die "$1 is not a regular file; refusing to use it" ;;
  esac
  [ "$(owner_uid "$1")" = 0 ] || die "$1 is not owned by root; refusing to use it"
  [ $((0$(mode_of "$1") & 022)) = 0 ] || die "$1 is group/world-writable; refusing to use it"
}

check_marker() {
  check_root_path "$MARKER_DIR" dir
  check_root_path "$MARKER" file
}

old_marker_usable() { [ -f "$OLD_MARKER" ] && [ ! -L "$OLD_MARKER" ]; }

# The marker that answers `owns`: the new one, else (read-only) the old one.
marker_source() {
  if [ -f "$MARKER" ]; then
    echo "$MARKER"
  elif old_marker_usable; then
    echo "$OLD_MARKER"
  fi
}

owns() {
  src=$(marker_source)
  [ -n "$src" ] && grep -qxF "$1" "$src"
}

# Replace $MARKER with its current lines plus $1 (temp file + rename in the
# root-owned dir, so nothing outside it is ever opened for writing).
write_marker() { # extra-line (may be empty)
  check_marker
  tmpm=$(mktemp "$MARKER_DIR/.installed.XXXXXX")
  if [ -f "$MARKER" ]; then cat "$MARKER" >"$tmpm"; fi
  if [ -n "$1" ]; then echo "$1" >>"$tmpm"; fi
  chmod 0644 "$tmpm"
  mv -f "$tmpm" "$MARKER"
}

record() {
  if [ -f "$MARKER" ] && grep -qxF "$1" "$MARKER"; then return 0; fi
  write_marker "$1"
}

# Create the root-owned marker dir and move an old data-dir marker into it:
# its known lines are copied as data, then the old path is unlinked.
prepare_marker() {
  check_marker
  install -d -m 0755 -o 0 -g 0 "$MARKER_DIR"
  check_marker
  if [ -e "$OLD_MARKER" ] || [ -L "$OLD_MARKER" ]; then
    if old_marker_usable; then
      say "Moving the install record to $MARKER"
      echo "$KNOWN_LINES" | while IFS= read -r line; do
        if grep -qxF "$line" "$OLD_MARKER"; then record "$line"; fi
      done
    fi
    rm -f "$OLD_MARKER"
  fi
  [ -f "$MARKER" ] || write_marker ""
}

# --- helpers -----------------------------------------------------------------
fetch() { # url dest
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    die "need curl or wget"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

verify() { # file expected-hash label
  actual=$(sha256_of "$1")
  [ "$actual" = "$2" ] || die "checksum mismatch for $3 (expected $2, got $actual)"
}

# Single-quote $1 for sh -c (embedded ' becomes '\'').
shquote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

run_as_svc() {
  if command -v runuser >/dev/null 2>&1; then
    runuser -u "$SVC_USER" -- "$@"
  else
    # util-linux and busybox su both parse options after USER, so the
    # arguments cannot be passed through; quote each into the command.
    svc_cmd='exec'
    for a in "$@"; do svc_cmd="$svc_cmd $(shquote "$a")"; done
    su -s /bin/sh "$SVC_USER" -c "$svc_cmd"
  fi
}

# Die when <path> exists (even as a dangling symlink) and the marker does not
# list it.
refuse_foreign() { # path marker-line
  if { [ -e "$1" ] || [ -L "$1" ]; } && ! owns "$2"; then
    die "$1 already exists and was not installed by shoes-admin; refusing to overwrite it"
  fi
}

dir_is_empty() { [ -z "$(ls -A "$1" 2>/dev/null)" ]; }

# One line per file the service runs from: its SHA-256, or "none".
installed_state() {
  for f in "$BIN_DIR/shoes" "$BIN_DIR/shoes-admin" "$UNIT"; do
    if [ -f "$f" ]; then sha256_of "$f"; else echo none; fi
  done
}

group_gid() { # name; prints the gid when the group exists
  if command -v getent >/dev/null 2>&1; then
    getent group "$1" | cut -d: -f3
  else
    sed -n "s/^$1:[^:]*:\([0-9]*\):.*/\1/p" /etc/group 2>/dev/null || true
  fi
}

# Die unless the directory holding the shoes binary also holds its licences.
check_licenses() { # dir tarball
  for f in LICENSE THIRD_PARTY_NOTICES.md; do
    [ -f "$1/$f" ] || die "no $f in $2"
  done
  [ -d "$1/licenses" ] || die "no licenses/ in $2"
}

# Replace $LIC_DIR with the licence files from <dir>. Only called once
# refuse_foreign has passed, so whatever is there is ours.
install_licenses() { # dir
  [ ! -L "$LIC_DIR" ] || die "$LIC_DIR is a symlink; refusing to use it"
  install -d -m 0755 "$WORK/lic"
  install -m 0644 "$1/LICENSE" "$1/THIRD_PARTY_NOTICES.md" "$WORK/lic/"
  cp -R "$1/licenses" "$WORK/lic/licenses"
  install -d -m 0755 "$(dirname "$LIC_DIR")"
  rm -rf "${LIC_DIR:?}"
  cp -R "$WORK/lic" "$LIC_DIR"
  chmod -R u+rwX,go+rX,go-w "$LIC_DIR"
  record "$LIC_LINE"
}

# Refuse a path that is absolute or has a `..` component.
check_member_path() { # path tarball what
  case "$1" in
    /*) die "$2 has an absolute $3 ($1); refusing to extract it" ;;
    .. | ../* | */.. | */../*) die "$2 has a $3 with '..' ($1); refusing to extract it" ;;
  esac
}

# Extract <tarball> into the empty <dir> after checking its listing: no
# absolute paths, no `..` components, and no link whose target is absolute or
# has a `..` (a relative target without one stays inside <dir>). The checks
# read the plain and the verbose listing, which GNU tar, busybox tar and
# bsdtar all print the same way for this; --no-same-owner keeps root from
# restoring the archive's owners.
safe_extract() { # tarball dir
  names=$(tar -tzf "$1") || die "cannot list $1"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    check_member_path "$name" "$1" "path"
  done <<NAMES_EOF
$names
NAMES_EOF
  long=$(tar -tvzf "$1") || die "cannot list $1"
  while IFS= read -r line; do
    case "$line" in
      *" -> "*) check_member_path "${line##* -> }" "$1" "link target" ;;
      *" link to "*) check_member_path "${line##* link to }" "$1" "link target" ;;
      [lh]*) die "$1 has a link this script cannot check ($line); refusing to extract it" ;;
    esac
  done <<LONG_EOF
$long
LONG_EOF
  tar --no-same-owner -xzf "$1" -C "$2"
}

# Remove the download/extract dir. Runs at most once: it clears $WORK.
cleanup_work() {
  if [ -n "${WORK:-}" ]; then rm -rf "$WORK"; fi
  WORK=
}

on_signal() { # exit-status
  trap - EXIT HUP INT TERM
  cleanup_work
  exit "$1"
}

# --- uninstall ---------------------------------------------------------------
uninstall() {
  check_marker
  [ -n "$(marker_source)" ] || die "$MARKER not found: nothing here was installed by this script (nothing removed)"
  if owns "unit /etc/systemd/system/shoes-admin.service"; then
    if [ "$SYSTEMD" = 1 ]; then
      systemctl disable --now shoes-admin 2>/dev/null || true
    fi
    rm -f "${UNIT:?}"
    if [ "$SYSTEMD" = 1 ]; then
      systemctl daemon-reload 2>/dev/null || true
    fi
  fi
  if owns "bin /usr/local/bin/shoes"; then rm -f "${BIN_DIR:?}/shoes"; fi
  if owns "bin /usr/local/bin/shoes-admin"; then rm -f "${BIN_DIR:?}/shoes-admin"; fi
  if owns "$LIC_LINE"; then
    rm -rf "${LIC_DIR:?}"
    rmdir "$(dirname "$LIC_DIR")" 2>/dev/null || true
  fi
  if [ "$PURGE" = 0 ]; then
    say "Removed shoes-admin and binaries; kept $DATA_DIR and $CONF_DIR (use --purge to delete)"
    return
  fi
  if owns "dir /etc/shoes"; then
    rm -f "${CONF_DIR:?}/main.yaml" "${CONF_DIR:?}/panel.shoes.yaml"
    rmdir "$CONF_DIR" 2>/dev/null || say "Kept $CONF_DIR: it holds files this script did not write"
  fi
  created_user=0
  if owns "user shoes"; then created_user=1; fi
  kept_gid=
  if owns "group shoes kept"; then kept_gid=$(group_gid "$SVC_USER"); fi
  rm -rf "${DATA_DIR:?}"
  rm -f "$MARKER"
  rmdir "$MARKER_DIR" 2>/dev/null || true
  if [ "$created_user" = 1 ] && id "$SVC_USER" >/dev/null 2>&1; then
    userdel "$SVC_USER" 2>/dev/null || deluser "$SVC_USER" 2>/dev/null || true
    # userdel and deluser drop the user's same-named group with it. When that
    # group was there before the install, put it back with its gid.
    if [ -n "$kept_gid" ] && [ -z "$(group_gid "$SVC_USER")" ]; then
      groupadd -g "$kept_gid" "$SVC_USER" 2>/dev/null ||
        addgroup -S -g "$kept_gid" "$SVC_USER" 2>/dev/null ||
        echo "install.sh: warning: could not restore group $SVC_USER (gid $kept_gid)" >&2
    fi
  fi
  say "Removed shoes-admin, binaries, data and config"
}

# --- pins --------------------------------------------------------------------
load_pins() {
  case "$SHOES_VERSION" in
    @*)
      # Only a script run from a file (a repo checkout) reads the pins next to
      # it. Piped into sh, $0 is the shell and the cwd is not to be trusted.
      pins=
      if [ -f "$0" ]; then
        case "$(basename "$0")" in
          *.sh) pins="$(cd "$(dirname "$0")" && pwd)/shoes-pins.env" ;;
        esac
      fi
      if [ -z "$pins" ] || [ ! -f "$pins" ]; then
        die "shoes version is not baked in; use the released install.sh or run deploy/install.sh from a checkout"
      fi
      # shellcheck disable=SC1090
      . "$pins"
      ;;
  esac
}

write_unit() {
  install -d -m 0755 "$(dirname "$UNIT")"
  cat >"$UNIT" <<'UNIT_EOF'
[Unit]
Description=shoes-admin panel hub and shoes supervisor
Documentation=https://github.com/AYastrebov/shoes-panel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=shoes
Group=shoes
ExecStart=/usr/local/bin/shoes-admin serve
Restart=on-failure
RestartSec=2
KillMode=mixed
TimeoutStopSec=15
# shoes binds listener ports below 1024 as the unprivileged user.
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/shoes-admin /etc/shoes
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT_EOF
  chmod 0644 "$UNIT"
}

main() {
  PREFIX=${PREFIX:-/}
  PREFIX=${PREFIX%/}
  MODE=install
  PURGE=0
  LISTEN=
  SYSTEMD=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --upgrade) MODE=upgrade ;;
      --uninstall) MODE=uninstall ;;
      --purge) PURGE=1 ;;
      --no-systemd) SYSTEMD=0 ;;
      --listen)
        [ $# -ge 2 ] || die "--listen needs an address"
        LISTEN=$2
        shift
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      *) die "unknown option: $1" ;;
    esac
    shift
  done
  [ "$PURGE" = 0 ] || [ "$MODE" = uninstall ] || die "--purge only applies to --uninstall"

  BIN_DIR="$PREFIX/usr/local/bin"
  DATA_DIR="$PREFIX/var/lib/shoes-admin"
  CONF_DIR="$PREFIX/etc/shoes"
  UNIT="$PREFIX/etc/systemd/system/shoes-admin.service"
  LIC_DIR="$PREFIX/usr/local/share/licenses/shoes"
  MARKER_DIR="$PREFIX/var/lib/shoes-admin-installer"
  MARKER="$MARKER_DIR/installed"
  OLD_MARKER="$DATA_DIR/.installed-by-shoes-admin"

  [ "$(uname -s)" = Linux ] || die "Linux only"
  [ "$(id -u)" = 0 ] || die "must run as root"

  if [ "$MODE" = uninstall ]; then
    uninstall
    exit 0
  fi

  # --- architecture ----------------------------------------------------------
  ARCH=$(uname -m)
  case "$ARCH" in
    x86_64 | aarch64) ;;
    *) die "Unsupported architecture: $ARCH (x86_64 and aarch64 only)" ;;
  esac

  load_pins
  SHOES_ADMIN_VERSION=${SHOES_ADMIN_VERSION:-$BAKED_ADMIN_VERSION}

  # --- refuse to take over what is not ours, before anything is written ------
  if [ "$MODE" = upgrade ] && [ ! -x "$BIN_DIR/shoes-admin" ]; then
    die "nothing to upgrade: $BIN_DIR/shoes-admin not found"
  fi
  if [ "$MODE" = install ] && [ -d "$CONF_DIR" ] && ! dir_is_empty "$CONF_DIR" &&
    ! owns "dir /etc/shoes"; then
    die "$CONF_DIR already exists; refusing to take it over"
  fi
  check_marker
  refuse_foreign "$BIN_DIR/shoes" "bin /usr/local/bin/shoes"
  refuse_foreign "$BIN_DIR/shoes-admin" "bin /usr/local/bin/shoes-admin"
  refuse_foreign "$LIC_DIR" "$LIC_LINE"
  refuse_foreign "$UNIT" "unit /etc/systemd/system/shoes-admin.service"

  eval "SHOES_SHA=\${SHOES_SHA256_${ARCH}_unknown_linux_musl}"
  SHOES_ASSET="shoes-${ARCH}-unknown-linux-musl.tar.gz"
  ADMIN_ASSET="shoes-admin-${SHOES_ADMIN_VERSION}-${ARCH}-unknown-linux-musl.tar.gz"

  WORK=$(mktemp -d)
  # dash runs the EXIT trap on exit but not when a signal kills it, so trap
  # HUP, INT and TERM too: clean up once, then exit with 128+signal.
  trap cleanup_work EXIT
  trap 'on_signal 129' HUP
  trap 'on_signal 130' INT
  trap 'on_signal 143' TERM

  # --- fetch and verify ------------------------------------------------------
  if [ -n "${SHOES_TARBALL:-}" ]; then
    shoes_tgz=$SHOES_TARBALL
  else
    say "Downloading shoes $SHOES_VERSION from $SHOES_REPO"
    shoes_tgz="$WORK/$SHOES_ASSET"
    fetch "https://github.com/${SHOES_REPO}/releases/download/${SHOES_VERSION}/${SHOES_ASSET}" "$shoes_tgz"
  fi
  verify "$shoes_tgz" "$SHOES_SHA" "shoes"

  if [ -n "${SHOES_ADMIN_TARBALL:-}" ]; then
    admin_tgz=$SHOES_ADMIN_TARBALL
    if [ -f "$admin_tgz.sha256" ]; then
      verify "$admin_tgz" "$(cut -d' ' -f1 <"$admin_tgz.sha256")" "shoes-admin"
    else
      echo "install.sh: warning: no $admin_tgz.sha256, skipping shoes-admin checksum" >&2
    fi
  else
    case "$SHOES_ADMIN_VERSION" in
      @*) die "shoes-admin version is not baked in; set SHOES_ADMIN_VERSION" ;;
    esac
    say "Downloading shoes-admin $SHOES_ADMIN_VERSION"
    base="https://github.com/${SHOES_ADMIN_REPO}/releases/download/v${SHOES_ADMIN_VERSION}"
    admin_tgz="$WORK/$ADMIN_ASSET"
    fetch "$base/$ADMIN_ASSET" "$admin_tgz"
    fetch "$base/$ADMIN_ASSET.sha256" "$WORK/admin.sha256"
    verify "$admin_tgz" "$(cut -d' ' -f1 <"$WORK/admin.sha256")" "shoes-admin"
  fi

  mkdir "$WORK/shoes" "$WORK/admin"
  safe_extract "$shoes_tgz" "$WORK/shoes"
  safe_extract "$admin_tgz" "$WORK/admin"
  shoes_bin=$(find "$WORK/shoes" -type f -name shoes | head -n1)
  admin_bin=$(find "$WORK/admin" -type f -name shoes-admin | head -n1)
  [ -n "$shoes_bin" ] || die "no shoes binary in $shoes_tgz"
  [ -n "$admin_bin" ] || die "no shoes-admin binary in $admin_tgz"
  check_licenses "$(dirname "$shoes_bin")" "$shoes_tgz"

  # --- install ---------------------------------------------------------------
  state_before=$(installed_state)
  created_user=0
  kept_group=0
  if ! id "$SVC_USER" >/dev/null 2>&1; then
    # A `shoes` group without the user (left by another package, or made by
    # hand) becomes the user's primary group instead of failing useradd.
    if [ -n "$(group_gid "$SVC_USER")" ]; then
      say "Creating system user $SVC_USER in the existing group $SVC_USER"
      kept_group=1
    else
      say "Creating system user $SVC_USER"
    fi
    if command -v useradd >/dev/null 2>&1; then
      if [ "$kept_group" = 1 ]; then
        useradd --system -g "$SVC_USER" --no-create-home --home-dir /nonexistent \
          --shell /usr/sbin/nologin "$SVC_USER"
      else
        useradd --system --user-group --no-create-home --home-dir /nonexistent \
          --shell /usr/sbin/nologin "$SVC_USER"
      fi
    else
      if [ "$kept_group" = 0 ]; then addgroup -S "$SVC_USER"; fi
      adduser -S -G "$SVC_USER" -H -h /nonexistent -s /sbin/nologin "$SVC_USER"
    fi
    created_user=1
  fi

  install -d -m 0700 -o "$SVC_USER" -g "$SVC_USER" "$DATA_DIR"
  prepare_marker
  if [ "$created_user" = 1 ]; then record "user shoes"; fi
  if [ "$kept_group" = 1 ]; then record "group shoes kept"; fi

  install -d -m 0755 "$BIN_DIR"
  install -m 0755 "$shoes_bin" "$BIN_DIR/shoes"
  record "bin /usr/local/bin/shoes"
  install -m 0755 "$admin_bin" "$BIN_DIR/shoes-admin"
  record "bin /usr/local/bin/shoes-admin"
  install_licenses "$(dirname "$shoes_bin")"

  # An --upgrade over a config dir this script did not set up leaves it as is.
  if [ ! -d "$CONF_DIR" ] || dir_is_empty "$CONF_DIR" || owns "dir /etc/shoes"; then
    install -d -m 0750 -o "$SVC_USER" -g "$SVC_USER" "$CONF_DIR"
    record "dir /etc/shoes"
  fi

  # --- init (first install only) ---------------------------------------------
  if [ "$MODE" = install ] && [ ! -f "$DATA_DIR/shoes-admin.toml" ]; then
    say "Initialising"
    if [ -n "$LISTEN" ]; then
      run_as_svc "$BIN_DIR/shoes-admin" --data-dir "$DATA_DIR" init \
        --config-dir "$CONF_DIR" --shoes-bin "$BIN_DIR/shoes" --listen "$LISTEN"
    else
      run_as_svc "$BIN_DIR/shoes-admin" --data-dir "$DATA_DIR" init \
        --config-dir "$CONF_DIR" --shoes-bin "$BIN_DIR/shoes"
    fi
  else
    if [ "$MODE" = install ]; then
      say "Existing configuration found in $DATA_DIR; skipping init"
    fi
    # The address lives in shoes-admin.toml, which only init writes; the
    # installer never edits it.
    if [ -n "$LISTEN" ]; then
      warn "--listen $LISTEN is ignored: it only applies to a first install," \
        "and the installer does not edit $DATA_DIR/shoes-admin.toml. To move" \
        "the panel, set listen in that file and restart shoes-admin."
    fi
  fi

  # --- unit ------------------------------------------------------------------
  write_unit
  record "unit /etc/systemd/system/shoes-admin.service"

  if [ "$SYSTEMD" = 1 ]; then
    systemctl daemon-reload
    if [ "$MODE" = upgrade ]; then
      systemctl restart shoes-admin
      say "Upgraded and restarted shoes-admin"
    elif systemctl is-active --quiet shoes-admin; then
      # A plain re-install over a running service: `enable --now` would leave
      # the old binaries running, so restart when anything it runs changed.
      systemctl enable shoes-admin
      if [ "$(installed_state)" != "$state_before" ]; then
        systemctl restart shoes-admin
        say "Restarted shoes-admin on the new binaries (journalctl -u shoes-admin)"
      else
        say "shoes-admin is running; nothing changed, so it was not restarted"
      fi
    else
      systemctl enable --now shoes-admin
      say "shoes-admin is running (journalctl -u shoes-admin)"
    fi
  else
    say "Done (--no-systemd: unit installed but not enabled)"
  fi
}

main "$@"
