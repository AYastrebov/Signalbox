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
set -eu

SHOES_VERSION="@SHOES_VERSION@"
# shellcheck disable=SC2034 # read via eval below
SHOES_SHA256_x86_64_unknown_linux_musl="@SHOES_SHA256_x86_64_unknown_linux_musl@"
# shellcheck disable=SC2034
SHOES_SHA256_aarch64_unknown_linux_musl="@SHOES_SHA256_aarch64_unknown_linux_musl@"
BAKED_ADMIN_VERSION="@SHOES_ADMIN_VERSION@"

SHOES_ADMIN_REPO="AYastrebov/shoes-panel"
PREFIX=${PREFIX:-/}
PREFIX=${PREFIX%/}
SVC_USER=shoes

die() { echo "install.sh: $*" >&2; exit 1; }
say() { echo "==> $*"; }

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
      sed -n '2,5p' "$0"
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

[ "$(uname -s)" = Linux ] || die "Linux only"
[ "$(id -u)" = 0 ] || die "must run as root"

# --- uninstall ---------------------------------------------------------------
if [ "$MODE" = uninstall ]; then
  if [ "$SYSTEMD" = 1 ]; then
    systemctl disable --now shoes-admin 2>/dev/null || true
  fi
  rm -f "$UNIT" "$BIN_DIR/shoes-admin" "$BIN_DIR/shoes"
  if [ "$SYSTEMD" = 1 ]; then
    systemctl daemon-reload 2>/dev/null || true
  fi
  if [ "$PURGE" = 1 ]; then
    rm -rf "$DATA_DIR" "$CONF_DIR"
    if id "$SVC_USER" >/dev/null 2>&1; then
      userdel "$SVC_USER" 2>/dev/null || deluser "$SVC_USER" 2>/dev/null || true
    fi
    say "Removed shoes-admin, binaries, data and config"
  else
    say "Removed shoes-admin and binaries; kept $DATA_DIR and $CONF_DIR (use --purge to delete)"
  fi
  exit 0
fi

# --- architecture ------------------------------------------------------------
ARCH=$(uname -m)
case "$ARCH" in
  x86_64 | aarch64) ;;
  *) die "Unsupported architecture: $ARCH (x86_64 and aarch64 only)" ;;
esac

# --- pins --------------------------------------------------------------------
case "$SHOES_VERSION" in
  @*)
    pins="$(cd "$(dirname "$0")" && pwd)/shoes-pins.env"
    [ -f "$pins" ] || die "shoes version is not baked in and $pins is missing"
    # shellcheck disable=SC1090
    . "$pins"
    ;;
esac
SHOES_ADMIN_VERSION=${SHOES_ADMIN_VERSION:-$BAKED_ADMIN_VERSION}

eval "SHOES_SHA=\${SHOES_SHA256_${ARCH}_unknown_linux_musl}"
SHOES_ASSET="shoes-${ARCH}-unknown-linux-musl.tar.gz"
ADMIN_ASSET="shoes-admin-${SHOES_ADMIN_VERSION}-${ARCH}-unknown-linux-musl.tar.gz"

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

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# --- fetch and verify --------------------------------------------------------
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
  [ "$SHOES_ADMIN_VERSION" != "@SHOES_ADMIN_VERSION@" ] || die "shoes-admin version is not baked in; set SHOES_ADMIN_VERSION"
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

# --- install -----------------------------------------------------------------
if [ "$MODE" = upgrade ] && [ ! -x "$BIN_DIR/shoes-admin" ]; then
  die "nothing to upgrade: $BIN_DIR/shoes-admin not found"
fi

if ! id "$SVC_USER" >/dev/null 2>&1; then
  say "Creating system user $SVC_USER"
  if command -v useradd >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin "$SVC_USER"
  else
    addgroup -S "$SVC_USER"
    adduser -S -G "$SVC_USER" -H -h /nonexistent -s /sbin/nologin "$SVC_USER"
  fi
fi

install -d -m 0755 "$BIN_DIR"
install -m 0755 "$shoes_bin" "$BIN_DIR/shoes"
install -m 0755 "$admin_bin" "$BIN_DIR/shoes-admin"
install -d -m 0700 -o "$SVC_USER" -g "$SVC_USER" "$DATA_DIR"
install -d -m 0750 -o "$SVC_USER" -g "$SVC_USER" "$CONF_DIR"

# --- init (first install only) -----------------------------------------------
run_as_svc() {
  if command -v runuser >/dev/null 2>&1; then
    runuser -u "$SVC_USER" -- "$@"
  else
    # Paths here never contain spaces.
    su -s /bin/sh "$SVC_USER" -c "exec $*"
  fi
}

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

# --- unit --------------------------------------------------------------------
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
