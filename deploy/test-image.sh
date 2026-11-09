#!/usr/bin/env bash
# Build the shoes-admin image, run it, and check it comes up.
#   CONTAINER=docker (default, CI) or container (Apple's CLI, local macOS)
#   IMAGE=<tag>       image tag to build and run (default shoes-admin:test)
#   PINS_FILE=<path>  override deploy/shoes-pins.env (used for the bad-sha check)
#   SKIP_BUILD=1      reuse an already built image
set -euo pipefail

CONTAINER=${CONTAINER:-docker}
IMAGE=${IMAGE:-shoes-admin:test}
NAME=shoes-admin-test-$$
ROOT=$(cd "$(dirname "$0")/.." && pwd)

cleanup() {
  "$CONTAINER" rm -f "$NAME" >/dev/null 2>&1 || "$CONTAINER" delete -f "$NAME" >/dev/null 2>&1 || true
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

# 2. run detached. Docker uses host networking (CI); Apple's container gives each
# container its own routable IP instead.
if [ "$CONTAINER" = docker ]; then
  "$CONTAINER" run -d --name "$NAME" --network host --cap-add NET_BIND_SERVICE "$IMAGE" >/dev/null
  HOST=127.0.0.1
else
  "$CONTAINER" run -d --name "$NAME" "$IMAGE" >/dev/null
  HOST=
fi

# 3. wait up to 30 s for both markers
ok=
for _ in $(seq 1 30); do
  logs=$("$CONTAINER" logs "$NAME" 2>&1 || true)
  if grep -q 'Servers ready' <<<"$logs" && grep -q 'Password:' <<<"$logs"; then ok=1; break; fi
  sleep 1
done
[ -n "$ok" ] || fail "no 'Servers ready' and 'Password:' within 30s"

# 4. fetch config.json under the panel path
panel=$(sed -n 's/^Panel: *//p' <<<"$logs" | head -n1)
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
js=$(grep -oE 'assets/[^"]+\.js' <<<"$index" | head -n1)
[ -n "$js" ] || fail "index.html references no assets/*.js"
code=$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "https://${HOST}:8443${path}/${js}") || fail "curl ${js} failed"
[ "$code" = 200 ] || fail "GET ${path}/${js} returned $code, want 200"

# 5. the controller secret init generated is nowhere in the log. It is read
# from the container's shoes-admin.toml and never printed; a leak exits
# without fail(), which would dump the log (and the secret) to CI output.
secret=$("$CONTAINER" exec "$NAME" sed -n 's/^controller_secret *= *"\(.*\)"$/\1/p' \
  /var/lib/shoes-admin/shoes-admin.toml) || fail "cannot read shoes-admin.toml"
[ -n "$secret" ] || fail "no controller_secret in shoes-admin.toml"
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

echo "PASS: ${IMAGE} serves ${path}/ (index, ${js}) and config.json as uid ${uid}, with shoes' licences"
