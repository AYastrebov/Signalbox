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
unset COMPOSE_FILE COMPOSE_PROJECT_NAME SHOES_ADMIN_IMAGE SHOES_ADMIN_VERSION
config() { # config <file>...
  local args=() f
  for f in "$@"; do args+=(-f "$f"); done
  docker compose --env-file "$DEPLOY/env.example" "${args[@]}" config
}

base=$(config "$DEPLOY/compose.yaml") || fail "compose.yaml"
grep -q 'network_mode: host' <<<"$base" || fail "compose.yaml: not on the host network"

bridge=$(config "$DEPLOY/compose.yaml" "$DEPLOY/compose.bridge.yaml") || fail "compose.bridge.yaml"
! grep -q network_mode <<<"$bridge" || fail "compose.bridge.yaml: still has a network_mode"
grep -q 'host_ip: 127.0.0.1' <<<"$bridge" || fail "compose.bridge.yaml: the panel isn't on 127.0.0.1"

build=$(config "$DEPLOY/compose.yaml" "$DEPLOY/compose.build.yaml") || fail "compose.build.yaml"
grep -q 'image: shoes-admin:dev' <<<"$build" || fail "compose.build.yaml: wrong image"
config "$DEPLOY/compose.yaml" "$DEPLOY/compose.bridge.yaml" "$DEPLOY/compose.build.yaml" >/dev/null || fail "bridge + build"

# env.example is valid with everything in it uncommented (settings start a
# line with "#NAME="; prose has a space after the #).
sed 's/^#\([A-Z_]*=\)/\1/' "$DEPLOY/env.example" >"$TMP/all.env"
grep -q '^SHOES_ADMIN_VERSION=' "$TMP/all.env" || fail "env.example: no settings found"
(cd "$DEPLOY" && docker compose --env-file "$TMP/all.env" config -q) || fail "env.example"

"$ROOT/tools/bake-compose.sh" 9.9.9 "$TMP/out"
image() { docker compose --env-file /dev/null -f "$TMP/out/compose.yaml" config --images; }
[ "$(image)" = ghcr.io/ayastrebov/shoes-admin:9.9.9 ] || fail "a release's image is $(image)"
got=$(SHOES_ADMIN_VERSION=1.2.3 image)
[ "$got" = ghcr.io/ayastrebov/shoes-admin:1.2.3 ] || fail "SHOES_ADMIN_VERSION gave $got"
got=$(SHOES_ADMIN_IMAGE=mirror/x:1 image)
[ "$got" = mirror/x:1 ] || fail "SHOES_ADMIN_IMAGE gave $got"
config "$TMP/out/compose.yaml" "$TMP/out/compose.bridge.yaml" >/dev/null || fail "a release's files"

echo "PASS: Compose files"
