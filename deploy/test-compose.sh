#!/usr/bin/env bash
# Check the Compose files: every combination parses, the overlays do what they
# say, and a release's copy is pinned. Starts nothing. Needs docker compose.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEPLOY=$ROOT/deploy
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

# Nothing from the caller's shell or a local deploy/.env.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME SIGNALBOX_IMAGE SIGNALBOX_VERSION SIGNALBOX_LISTEN PANEL_DOMAIN PANEL_PORT
config() { # config <file>...
  local args=() f
  for f in "$@"; do args+=(-f "$f"); done
  docker compose --env-file "$DEPLOY/env.example" "${args[@]}" config
}

base=$(config "$DEPLOY/compose.yaml") || fail "compose.yaml"
grep -q 'network_mode: host' <<<"$base" || fail "compose.yaml: not on the host network"
grep -q 'no-new-privileges:true' <<<"$base" || fail "compose.yaml: new privileges are allowed"

bridge=$(config "$DEPLOY/compose.yaml" "$DEPLOY/compose.bridge.yaml") || fail "compose.bridge.yaml"
! grep -q network_mode <<<"$bridge" || fail "compose.bridge.yaml: still has a network_mode"
grep -q 'host_ip: 127.0.0.1' <<<"$bridge" || fail "compose.bridge.yaml: the panel isn't on 127.0.0.1"

build=$(config "$DEPLOY/compose.yaml" "$DEPLOY/compose.build.yaml") || fail "compose.build.yaml"
grep -q 'image: signalbox:dev' <<<"$build" || fail "compose.build.yaml: wrong image"
config "$DEPLOY/compose.yaml" "$DEPLOY/compose.bridge.yaml" "$DEPLOY/compose.build.yaml" >/dev/null || fail "bridge + build"

caddy=$(PANEL_DOMAIN=panel.test config "$DEPLOY/compose.yaml" "$DEPLOY/compose.caddy.yaml") || fail "compose.caddy.yaml"
grep -q 'SIGNALBOX_LISTEN: unix:/run/signalbox/hub.sock' <<<"$caddy" || fail "compose.caddy.yaml: the hub isn't on the socket"
grep -q 'PANEL_PORT: "8443"' <<<"$caddy" || fail "compose.caddy.yaml: the panel isn't on 8443"
! config "$DEPLOY/compose.yaml" "$DEPLOY/compose.caddy.yaml" >/dev/null 2>&1 || fail "compose.caddy.yaml: no PANEL_DOMAIN, and no complaint"
PANEL_DOMAIN=panel.test config "$DEPLOY/compose.yaml" "$DEPLOY/compose.caddy.yaml" "$DEPLOY/compose.build.yaml" >/dev/null || fail "caddy + build"

# env.example is valid with everything in it uncommented (settings start a
# line with "#NAME="; prose has a space after the #).
sed 's/^#\([A-Z_]*=\)/\1/' "$DEPLOY/env.example" >"$TMP/all.env"
grep -q '^SIGNALBOX_VERSION=' "$TMP/all.env" || fail "env.example: no settings found"
(cd "$DEPLOY" && docker compose --env-file "$TMP/all.env" config -q) || fail "env.example"

"$ROOT/tools/bake-compose.sh" 9.9.9 "$TMP/out"
image() { docker compose --env-file /dev/null -f "$TMP/out/compose.yaml" config --images; }
[ "$(image)" = ghcr.io/ayastrebov/signalbox:9.9.9 ] || fail "a release's image is $(image)"
got=$(SIGNALBOX_VERSION=1.2.3 image)
[ "$got" = ghcr.io/ayastrebov/signalbox:1.2.3 ] || fail "SIGNALBOX_VERSION gave $got"
got=$(SIGNALBOX_IMAGE=mirror/x:1 image)
[ "$got" = mirror/x:1 ] || fail "SIGNALBOX_IMAGE gave $got"
config "$TMP/out/compose.yaml" "$TMP/out/compose.bridge.yaml" >/dev/null || fail "a release's files"
PANEL_DOMAIN=panel.test config "$TMP/out/compose.yaml" "$TMP/out/compose.caddy.yaml" >/dev/null || fail "a release's files with Caddy"
[ -f "$TMP/out/Caddyfile" ] || fail "a release has no Caddyfile"

echo "PASS: Compose files"
