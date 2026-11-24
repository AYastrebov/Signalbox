#!/bin/sh
# The users spike (spec 24, section 6), run inside a Linux container:
#
#   run.sh <shoes-binary> <lab-dir with gen.py and sample.py> <out-dir>
#
# Needs python3, curl and openssl. Everything talks over 127.0.0.1.
# COUNTS_ONLY=1 stops after the counting runs, skipping the reload tests.
set -eu
SHOES=$1
LAB=$2
OUT=$3
W=$(mktemp -d)
cd "$W"

openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 \
  -subj "/CN=lab.test" -addext "subjectAltName=DNS:*.lab.test" -keyout key.pem -out cert.pem 2>/dev/null
mkdir www
dd if=/dev/urandom of=www/big bs=1M count=100 2>/dev/null
dd if=/dev/urandom of=www/small bs=1K count=10 2>/dev/null
dd if=/dev/urandom of=www/medium bs=1K count=50 2>/dev/null
(cd www && exec python3 -m http.server 8000 --bind 127.0.0.1 >/dev/null 2>&1) &
ORIGIN=$!

api() { curl -s -H "Authorization: Bearer lab" "$@"; }
totals() { api http://127.0.0.1:9090/connections | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["uploadTotal"], d["downloadTotal"])'; }
now() { python3 -c 'import time; print(time.time())'; }

start() { # start <users> [dedicated] [grace]
  python3 "$LAB/gen.py" "$W" "$@"
  "$SHOES" check server.yaml >/dev/null
  "$SHOES" --no-reload server.yaml >server.log 2>&1 &
  SERVER=$!
  "$SHOES" --no-reload client.yaml >client.log 2>&1 &
  CLIENT=$!
  i=0
  until api http://127.0.0.1:9090/version >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -lt 100 ] || { echo "server did not start"; cat server.log; exit 1; }
    sleep 0.1
  done
  sleep 1
}
stop() { kill "$SERVER" "$CLIENT" 2>/dev/null || true; wait "$SERVER" "$CLIENT" 2>/dev/null || true; }

get() { # get <socks-port> <path> [curl options]: prints the bytes curl received, headers included
  port=$1; path=$2; shift 2
  curl -s -o /dev/null -w '%{size_download} %{size_header}\n' --socks5-hostname "127.0.0.1:$port" "$@" "http://127.0.0.1:8000/$path" || echo "0 0"
}

workload() { # workload <name> <socks-port>: prints the bytes received
  case $1 in
    bulk) get "$2" big --limit-rate 10M ;;
    short-fast) n=0; while [ "$n" -lt 300 ]; do get "$2" small; n=$((n + 1)); done ;;
    short-slow)
      for _ in 1 2 3 4; do
        (n=0; while [ "$n" -lt 25 ]; do get "$2" medium --limit-rate 100K; n=$((n + 1)); done) &
      done
      wait ;;
  esac | awk '{b += $1 + $2} END {print b}'
}

# 1a: a target that inherits the listener's rules. What scope do its connections report?
start 3 3 - inherit
python3 "$LAB/sample.py" 0.25 "$OUT/inherit.json" & S1=$!
pids=""
for port in 31001 31002 32001 32002; do get "$port" big --limit-rate 20M >/dev/null & pids="$pids $!"; done
# shellcheck disable=SC2086 # a list of pids
wait $pids
kill "$S1"; wait "$S1" 2>/dev/null || true
stop

# 1b and 2: scopes and under-counting. Users 1 and 2 run the same workload at once, per placement.
start 3
api http://127.0.0.1:9090/rules >"$OUT/rules.json"
for placement in ded:30000 ws:31000 sni:32000 list:33000; do
  name=${placement%%:*}; base=${placement##*:}
  for load in bulk short-fast short-slow; do
    before=$(totals)
    python3 "$LAB/sample.py" 1 "$OUT/$name-$load-1000ms.json" & S1=$!
    python3 "$LAB/sample.py" 0.25 "$OUT/$name-$load-250ms.json" & S2=$!
    sleep 0.5
    workload "$load" $((base + 1)) >"$W/u1" & A=$!
    workload "$load" $((base + 2)) >"$W/u2" & B=$!
    wait "$A" "$B"
    sleep 0.3
    kill "$S1" "$S2"; wait "$S1" "$S2" 2>/dev/null || true
    echo "$name $load u1=$(cat "$W/u1") u2=$(cat "$W/u2") before=($before) after=($(totals))" | tee -a "$OUT/truth.txt"
  done
done
stop

# 3: reload time and session loss, with 50 and 500 dedicated listeners.
reload_test() { # reload_test <label> <dedicated> <grace or empty>
  label=$1; n=$2; grace=${3:-}
  start 3 "$n" "${grace:--}"
  # Three slow downloads that outlast the test, one per placement, as user 1.
  for port in 30001 31001 32001; do
    get "$port" big --limit-rate 50K --max-time 120 >/dev/null &
  done
  sleep 2
  ready=$(grep -c "Servers ready" server.log || true)
  next=$((n + 1))
  cat >>server.yaml <<EOF
- name: ded.added
  address: 127.0.0.1:$((20000 + next))
  protocol:
    type: vless
    user_id: 6f1d2c3a-0000-4000-8000-000000000001
  rules:
    - mask: 0.0.0.0/0
      action: allow
      client_chain: direct
EOF
  t0=$(now)
  kill -HUP "$SERVER"
  i=0
  until [ "$(grep -c "Servers ready" server.log || true)" -gt "$ready" ]; do
    i=$((i + 1)); [ "$i" -lt 3000 ] || break
    sleep 0.01
  done
  t1=$(now)
  sleep 1
  alive_1s=$(api http://127.0.0.1:9090/connections | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["connections"] or []))')
  sleep 9
  alive_10s=$(api http://127.0.0.1:9090/connections | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["connections"] or []))')
  # Enforcement: close what is left through the controller, and time it.
  ids=$(api http://127.0.0.1:9090/connections | python3 -c 'import json,sys; print(" ".join(c["id"] for c in json.load(sys.stdin)["connections"] or []))')
  t2=$(now)
  for id in $ids; do api -X DELETE "http://127.0.0.1:9090/connections/$id" >/dev/null; done
  sleep 1
  alive_closed=$(api http://127.0.0.1:9090/connections | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["connections"] or []))')
  python3 -c "print('$label listeners=$n grace=${grace:-default} reload_seconds=%.3f alive_after_1s=$alive_1s alive_after_10s=$alive_10s alive_after_delete=$alive_closed delete_at=%.2f' % ($t1 - $t0, $t2 - $t0))" | tee -a "$OUT/reload.txt"
  grep -i -E "reload|ready|drain|generation" server.log | tail -6 >>"$OUT/reload-log.txt"
  stop
  pkill curl 2>/dev/null || true
}
[ -z "${COUNTS_ONLY:-}" ] || { kill "$ORIGIN" 2>/dev/null || true; echo "done"; exit 0; }
reload_test fifty 50
reload_test five-hundred 500
reload_test fifty-grace5 50 5

kill "$ORIGIN" 2>/dev/null || true
echo "done"
