#!/usr/bin/env bash
# Build the signalbox image, run it, and check it comes up. With docker it
# runs as deploy/compose.yaml says, and what that file promises is checked too.
#   CONTAINER=docker (default, CI) or container (Apple's CLI, local macOS)
#   IMAGE=<tag>       image tag to build and run (default signalbox:test)
#   PINS_FILE=<path>  override deploy/shoes-pins.env (used for the bad-sha check)
#   SKIP_BUILD=1      reuse an already built image
set -euo pipefail

CONTAINER=${CONTAINER:-docker}
IMAGE=${IMAGE:-signalbox:test}
PROJECT=signalbox-test-$$
NAME=$PROJECT
[ "$CONTAINER" != docker ] || NAME=$PROJECT-signalbox-1 # what compose calls it
ROOT=$(cd "$(dirname "$0")/.." && pwd)

# The shipped file, with nothing from the caller's shell or a local deploy/.env.
unset SIGNALBOX_LISTEN
FILES=(-f "$ROOT/deploy/compose.yaml")
compose() {
  SIGNALBOX_IMAGE=$IMAGE PANEL_DOMAIN=panel.test PANEL_PORT=9443 \
    docker compose -p "$PROJECT" --env-file /dev/null "${FILES[@]}" "$@"
}
CADDY=$(mktemp -d)

cleanup() {
  if [ "$CONTAINER" = docker ]; then
    compose down -v >/dev/null 2>&1 || true # reads the files in $CADDY
  else
    "$CONTAINER" rm -f "$NAME" >/dev/null 2>&1 || "$CONTAINER" delete -f "$NAME" >/dev/null 2>&1 || true
  fi
  rm -rf "$CADDY"
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; "$CONTAINER" logs "$NAME" 2>&1 | sed 's/^/  | /' >&2 || true; exit 1; }

# 1. build
if [ -z "${SKIP_BUILD:-}" ]; then
  build_args=()
  [ -n "${PINS_FILE:-}" ] && build_args+=(--build-arg "PINS_FILE=${PINS_FILE}")
  # ${a[@]+"${a[@]}"}: bash 3.2 (macOS) treats an empty array as unset under set -u.
  "$CONTAINER" build ${build_args[@]+"${build_args[@]}"} -t "$IMAGE" -f "$ROOT/deploy/Dockerfile" "$ROOT"
fi

# 2. run detached. Compose uses the host network; Apple's container gives each
# container its own routable IP instead.
if [ "$CONTAINER" = docker ]; then
  compose up -d --pull never || fail "docker compose up"
  HOST=127.0.0.1
else
  "$CONTAINER" run -d --name "$NAME" "$IMAGE" >/dev/null
  HOST=
fi

healthy() { # Docker's own health check passes within 30 s
  local got
  for _ in $(seq 1 30); do
    got=$(docker inspect "$NAME" --format '{{.State.Health.Status}}')
    [ "$got" != healthy ] || return 0
    sleep 1
  done
  fail "the container is $got: $(docker inspect "$NAME" --format '{{json .State.Health.Log}}')"
}
wait_log() { # wait_log <text>...: all of them, in the log; sets $logs
  local text missing
  for _ in $(seq 1 30); do
    logs=$("$CONTAINER" logs "$NAME" 2>&1 || true)
    missing=
    for text in "$@"; do grep -qF -- "$text" <<<"$logs" || missing=$text; done
    [ -n "$missing" ] || return 0
    sleep 1
  done
  fail "no '$missing' in the log within 30s"
}
# 3. wait up to 30 s for both markers
wait_log 'Servers ready' 'Password:'

password=$(sed -n '/^Password: */{s///;s/ .*//p;q;}' <<<"$logs")

# 4. fetch config.json under the panel path
# (No `| head`: with pipefail, closing the pipe early can fail the pipeline.)
panel=$(sed -n '/^Panel: */{s///p;q;}' <<<"$logs")
[ -n "$panel" ] || fail "no 'Panel:' line in logs"
path=$(sed -E 's#^https?://[^/]+##' <<<"$panel")
path=${path%/}
if [ -z "$HOST" ]; then
  HOST=$("$CONTAINER" inspect "$NAME" | python3 -c '
import json,sys
def find(o):
    if isinstance(o,dict):
        if "ipv4Address" in o: return o["ipv4Address"]
        for v in o.values():
            r=find(v)
            if r: return r
    elif isinstance(o,list):
        for v in o:
            r=find(v)
            if r: return r
print(find(json.load(sys.stdin)).split("/")[0])')
fi
body=$(curl -sk --max-time 10 "https://${HOST}:8443${path}/config.json") || fail "curl failed"
[ "$body" = '{"mode":"hub"}' ] || fail "unexpected config.json body: $body"

# 4b. the panel itself is embedded: index page with the rewritten <base>, and
# one of its hashed JS bundles.
code=$(curl -sk --max-time 10 -o /tmp/index.$$ -w '%{http_code}' "https://${HOST}:8443${path}/") || fail "curl ${path}/ failed"
[ "$code" = 200 ] || { rm -f /tmp/index.$$; fail "GET ${path}/ returned $code, want 200"; }
index=$(cat /tmp/index.$$); rm -f /tmp/index.$$
grep -qF "<base href=\"${path}/\">" <<<"$index" || fail "index.html lacks <base href=\"${path}/\">"
js=$(grep -oE 'assets/[^"]+\.js' <<<"$index" || true)
js=${js%%$'\n'*}
[ -n "$js" ] || fail "index.html references no assets/*.js"
code=$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "https://${HOST}:8443${path}/${js}") || fail "curl ${js} failed"
[ "$code" = 200 ] || fail "GET ${path}/${js} returned $code, want 200"

# 5. the controller secret init generated is nowhere in the log. It is read
# from the container's signalbox.toml and never printed; a leak exits
# without fail(), which would dump the log (and the secret) to CI output.
secret=$("$CONTAINER" exec "$NAME" sed -n 's/^controller_secret *= *"\(.*\)"$/\1/p' \
  /var/lib/signalbox/signalbox.toml) || fail "cannot read signalbox.toml"
[ -n "$secret" ] || fail "no controller_secret in signalbox.toml"
# (Captured first: with pipefail, grep -q closing the pipe early could fail
# the pipeline and hide a match.)
logs=$("$CONTAINER" logs "$NAME" 2>&1 || true)
if grep -qF -- "$secret" <<<"$logs"; then
  echo "FAIL: the container log contains the controller secret (log not shown)" >&2
  exit 1
fi
unset secret

# 6. runs unprivileged
uid=$("$CONTAINER" exec "$NAME" id -u)
[ "$uid" = 65532 ] || fail "exec uid is $uid, want 65532"
pid1=$("$CONTAINER" exec "$NAME" stat -c %u /proc/1)
[ "$pid1" = 65532 ] || fail "pid 1 uid is $pid1, want 65532"

# 7. shoes' licence files ship with it, readable by the service user
lic=/usr/share/licenses/shoes
for f in LICENSE THIRD_PARTY_NOTICES.md; do
  "$CONTAINER" exec "$NAME" sh -c "test -s $lic/$f && cat $lic/$f >/dev/null" || fail "$lic/$f missing or unreadable"
done
"$CONTAINER" exec "$NAME" sh -c "test -d $lic/licenses && [ -n \"\$(ls -A $lic/licenses)\" ] && cat $lic/licenses/* >/dev/null" ||
  fail "$lic/licenses missing, empty or unreadable"

# 8. what deploy/compose.yaml promises
if [ "$CONTAINER" = docker ]; then
  got=$(docker inspect "$NAME" --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}} {{.HostConfig.LogConfig.Config}}')
  [ "$got" = 'true [ALL] [no-new-privileges:true] map[max-file:3 max-size:10m]' ] || fail "read-only root, dropped capabilities, no new privileges, log limits: $got"
  healthy
  # shellcheck disable=SC2016 # expanded in the container
  files=$(docker exec "$NAME" sh -c 'awk "/open files/ {print \$4}" "/proc/$(pidof shoes)/limits"')
  [ "$files" -gt 1024 ] || fail "shoes may open only $files files"
  docker exec "$NAME" touch /tmp/x || fail "/tmp isn't writable"

  # A new container keeps the panel's path and the config, which now has a
  # listener on a port below 1024. (`down` first: a plain recreate carries over
  # the image's anonymous volumes, which would hide a missing named one.)
  docker exec -i "$NAME" sh -c 'cat >/etc/signalbox/panel.shoes.yaml' <<'YAML' || fail "writing panel.shoes.yaml"
- address: "127.0.0.1:843"
  protocol:
    type: http
YAML
  compose down || fail "docker compose down"
  compose up -d --pull never || fail "docker compose up, again"
  wait_log '127.0.0.1:843' 'Servers ready'
  ! grep -qF 'signalbox initialized' <<<"$logs" || fail "a new container started over"
  body=$(curl -sk --max-time 10 "https://${HOST}:8443${path}/config.json") || fail "curl failed after starting again"
  [ "$body" = '{"mode":"hub"}' ] || fail "unexpected config.json after starting again: $body"
  curl -s --max-time 10 -o /dev/null -p -x http://127.0.0.1:843 "https://${HOST}:8443/" -k || fail "the listener on port 843 doesn't proxy"

  # 9. behind Caddy, as shipped but for who signs the certificate: Let's
  # Encrypt can't reach a test.
  cp "$ROOT/deploy/compose.yaml" "$ROOT/deploy/compose.caddy.yaml" "$CADDY/"
  sed 's/issuer acme {/issuer internal {/; /disable_tlsalpn_challenge/d' "$ROOT/deploy/Caddyfile" >"$CADDY/Caddyfile"
  grep -q 'issuer internal' "$CADDY/Caddyfile" || fail "deploy/Caddyfile has no ACME issuer to replace"
  FILES=(-f "$CADDY/compose.yaml" -f "$CADDY/compose.caddy.yaml")
  compose up -d --quiet-pull || fail "docker compose up with Caddy"
  healthy
  ! curl -sk --max-time 5 -o /dev/null "https://127.0.0.1:8443/" || fail "the hub still has port 8443 behind Caddy"
  sign_in() { # sign_in <from address> <password> [curl option]...: the status
    local from=$1 password=$2
    shift 2
    # The client's own X-Forwarded-For must not count.
    curl -sk --max-time 10 -o /dev/null -w '%{http_code}' --interface "$from" --resolve panel.test:9443:127.0.0.1 \
      -H 'Content-Type: application/json' -H 'Origin: https://panel.test:9443' -H 'X-Forwarded-For: 203.0.113.9' "$@" \
      --data-binary @- "https://panel.test:9443${path}/api/v1/auth/login" <<<"{\"username\":\"admin\",\"password\":\"$password\"}"
  }
  for _ in $(seq 1 20); do
    code=$(sign_in 127.0.0.3 "$password" -D "$CADDY/headers" || true)
    [ "$code" != 204 ] || break
    sleep 1
  done
  [ "$code" = 204 ] || { compose logs caddy >&2; fail "signing in through Caddy: $code"; }
  grep -qi '^set-cookie: .*; Secure' "$CADDY/headers" || fail "the cookie isn't Secure behind Caddy"
  for _ in 1 2 3 4 5; do code=$(sign_in 127.0.0.2 wrong); [ "$code" = 401 ] || fail "a wrong password got $code"; done
  code=$(sign_in 127.0.0.2 "$password")
  [ "$code" = 429 ] || fail "after five wrong passwords, the sixth try got $code"
  code=$(sign_in 127.0.0.3 "$password")
  [ "$code" = 204 ] || fail "one address's wrong passwords locked out another: $code"
fi

echo "PASS: ${IMAGE} serves ${path}/ (index, ${js}) and config.json as uid ${uid}, with shoes' licences"
