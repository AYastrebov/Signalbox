#!/bin/sh
# Bare-metal installer for the shoes-admin sidecar (panel hub + shoes supervisor).
#
#   install.sh [--upgrade | --uninstall [--purge]] [--listen ADDR] [--no-systemd]
#
# Installs shoes and shoes-admin to /usr/local/bin, creates the `shoes` system
# user, initialises the config (printing the panel URL and one-time admin
# password) and enables the shoes-admin systemd unit.
#
# Environment overrides (used by deploy/test-install.sh):
#   SHOES_TARBALL, SHOES_ADMIN_TARBALL  local tarballs instead of downloads
#   PREFIX                              install root (default /)
#   SHOES_ADMIN_VERSION                 release to download (default: baked in)
#
# Baking: the release step replaces the placeholder lines below (SHOES_VERSION,
# SHOES_SHA256_*, BAKED_ADMIN_VERSION) with the values from deploy/shoes-pins.env
# and the release version. While they are still placeholders (a repo checkout),
# the script sources deploy/shoes-pins.env when it sits next to the script.
#
# Everything runs from main(), called on the last line, so a truncated
# download (curl | sh) only defines functions and runs nothing.
#
# The installer records what it created in $DATA_DIR/.installed-by-shoes-admin
# (`user shoes`, `dir /etc/shoes`, `bin /usr/local/bin/...`, `unit ...`), and
# --uninstall / --purge remove only what that marker lists.
set -eu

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

usage() {
  cat <<'USAGE_EOF'
Bare-metal installer for the shoes-admin sidecar (panel hub + shoes supervisor).

  install.sh [--upgrade | --uninstall [--purge]] [--listen ADDR] [--no-systemd]

  --upgrade      replace the binaries and unit, keep data and config
  --uninstall    remove the service and the binaries this script installed
  --purge        with --uninstall: also delete the data, the config files it
                 wrote and the shoes user if this script created it
  --listen ADDR  panel listen address for the first install (default 0.0.0.0:8443)
  --no-systemd   install the unit but do not enable or start it
USAGE_EOF
}

# --- install marker ----------------------------------------------------------
# Only fixed, known lines are ever looked up, so the marker can never point
# the uninstaller at an arbitrary path.
owns() { [ -f "$MARKER" ] && grep -qxF "$1" "$MARKER"; }
record() {
  owns "$1" || echo "$1" >>"$MARKER"
  chmod 0644 "$MARKER"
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

run_as_svc() {
  if command -v runuser >/dev/null 2>&1; then
    runuser -u "$SVC_USER" -- "$@"
  else
    # Paths here never contain spaces.
    su -s /bin/sh "$SVC_USER" -c "exec $*"
  fi
}

dir_is_empty() { [ -z "$(ls -A "$1" 2>/dev/null)" ]; }

# --- uninstall ---------------------------------------------------------------
uninstall() {
  [ -f "$MARKER" ] || die "$MARKER not found: nothing here was installed by this script (nothing removed)"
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
  rm -rf "${DATA_DIR:?}"
  if [ "$created_user" = 1 ] && id "$SVC_USER" >/dev/null 2>&1; then
    userdel "$SVC_USER" 2>/dev/null || deluser "$SVC_USER" 2>/dev/null || true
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
  MARKER="$DATA_DIR/.installed-by-shoes-admin"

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
  if [ -e "$BIN_DIR/shoes" ] && ! owns "bin /usr/local/bin/shoes"; then
    die "$BIN_DIR/shoes already exists and was not installed by shoes-admin; refusing to overwrite it"
  fi

  eval "SHOES_SHA=\${SHOES_SHA256_${ARCH}_unknown_linux_musl}"
  SHOES_ASSET="shoes-${ARCH}-unknown-linux-musl.tar.gz"
  ADMIN_ASSET="shoes-admin-${SHOES_ADMIN_VERSION}-${ARCH}-unknown-linux-musl.tar.gz"

  WORK=$(mktemp -d)
  trap 'rm -rf "${WORK:?}"' EXIT

  # --- fetch and verify ------------------------------------------------------
  if [ -n "${SHOES_TARBALL:-}" ]; then
    shoes_tgz=$SHOES_TARBALL
  else
    say "Downloading shoes $SHOES_VERSION"
    shoes_tgz="$WORK/$SHOES_ASSET"
    fetch "https://github.com/cfal/shoes/releases/download/${SHOES_VERSION}/${SHOES_ASSET}" "$shoes_tgz"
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
  tar -xzf "$shoes_tgz" -C "$WORK/shoes"
  tar -xzf "$admin_tgz" -C "$WORK/admin"
  shoes_bin=$(find "$WORK/shoes" -type f -name shoes | head -n1)
  admin_bin=$(find "$WORK/admin" -type f -name shoes-admin | head -n1)
  [ -n "$shoes_bin" ] || die "no shoes binary in $shoes_tgz"
  [ -n "$admin_bin" ] || die "no shoes-admin binary in $admin_tgz"

  # --- install ---------------------------------------------------------------
  created_user=0
  if ! id "$SVC_USER" >/dev/null 2>&1; then
    say "Creating system user $SVC_USER"
    if command -v useradd >/dev/null 2>&1; then
      useradd --system --user-group --no-create-home --home-dir /nonexistent \
        --shell /usr/sbin/nologin "$SVC_USER"
    else
      addgroup -S "$SVC_USER"
      adduser -S -G "$SVC_USER" -H -h /nonexistent -s /sbin/nologin "$SVC_USER"
    fi
    created_user=1
  fi

  install -d -m 0700 -o "$SVC_USER" -g "$SVC_USER" "$DATA_DIR"
  if [ "$created_user" = 1 ]; then record "user shoes"; fi

  install -d -m 0755 "$BIN_DIR"
  install -m 0755 "$shoes_bin" "$BIN_DIR/shoes"
  record "bin /usr/local/bin/shoes"
  install -m 0755 "$admin_bin" "$BIN_DIR/shoes-admin"
  record "bin /usr/local/bin/shoes-admin"

  # An --upgrade over a config dir this script did not set up leaves it as is.
  if [ ! -d "$CONF_DIR" ] || dir_is_empty "$CONF_DIR" || owns "dir /etc/shoes"; then
    install -d -m 0750 -o "$SVC_USER" -g "$SVC_USER" "$CONF_DIR"
    record "dir /etc/shoes"
  fi

  # --- init (first install only) ---------------------------------------------
  if [ "$MODE" = install ]; then
    if [ -f "$DATA_DIR/shoes-admin.toml" ]; then
      say "Existing configuration found in $DATA_DIR; skipping init"
    else
      say "Initialising"
      if [ -n "$LISTEN" ]; then
        run_as_svc "$BIN_DIR/shoes-admin" --data-dir "$DATA_DIR" init \
          --config-dir "$CONF_DIR" --shoes-bin "$BIN_DIR/shoes" --listen "$LISTEN"
      else
        run_as_svc "$BIN_DIR/shoes-admin" --data-dir "$DATA_DIR" init \
          --config-dir "$CONF_DIR" --shoes-bin "$BIN_DIR/shoes"
      fi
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
    else
      systemctl enable --now shoes-admin
      say "shoes-admin is running (journalctl -u shoes-admin)"
    fi
  else
    say "Done (--no-systemd: unit installed but not enabled)"
  fi
}

main "$@"
