#!/bin/sh
# Stand-in for the shoes binary, driven by FAKE_SHOES_MODE.
if [ "$1" = "--version" ]; then
  echo "shoes 0.3.6"
  exit 0
fi
# Tests that run in parallel pass the mode as $1 instead of the environment.
mode="${FAKE_SHOES_MODE:-$1}"
case "$mode" in
  crash)
    echo "shoes: bind 127.0.0.1:19090: address in use" >&2
    exit 1
    ;;
  ready)
    echo "Servers ready"
    # `exec` keeps one process, so SIGTERM reaches the sleeper directly.
    exec sleep 100000
    ;;
  ignore-term)
    # Ready, and deaf to SIGTERM: only SIGKILL stops it. The sleepers'
    # output goes nowhere, so a killed shell leaves no pipe held open.
    trap '' TERM
    echo "Servers ready"
    while :; do
      sleep 1 >/dev/null 2>&1
    done
    ;;
  readyinfo)
    # shoes 0.3.6 logs everything, INFO included, to stderr.
    echo "INFO shoes: starting servers" >&2
    sleep 0.1
    echo "Servers ready"
    sleep 0.1
    echo "INFO shoes: listening on 127.0.0.1:19090" >&2
    exec sleep 100000
    ;;
  badutf8)
    printf 'x\377y\n'
    echo "Servers ready"
    exec sleep 100000
    ;;
  check)
    # check <main> <panel>: a dry run of the candidate panel file.
    panel="$3"
    msg=$(sed -n 's/^# fake: check-fail //p' "$panel" | head -n 1)
    if [ -n "$msg" ]; then
      echo "shoes: $panel: config[0]: $msg" >&2
      exit 1
    fi
    if grep -qx '# fake: check-hang' "$panel"; then
      # A grandchild too, as in a real hang; the pids (this shell's, then the
      # sleeper's) let tests see that a timeout kills both.
      sleep 100000 &
      # Written whole, then renamed, so a reader never sees half of it.
      echo "$$ $!" > "$2.check-pids.tmp"
      mv "$2.check-pids.tmp" "$2.check-pids"
      wait
    fi
    echo "Starting dry run."
    echo "Configuration valid"
    exit 0
    ;;
  reloadable)
    # reloadable <main> <panel>: serves until SIGTERM and answers SIGHUP
    # according to the marker in the panel file at that moment.
    panel="$3"
    hups=0
    echo "$hups" > "$panel.hups"
    has() { grep -qx "# fake: $1" "$panel"; }
    late=
    on_hup() {
      hups=$((hups + 1))
      echo "$hups" > "$panel.hups"
      delay=$(sed -n 's/^# fake: hup-late //p' "$panel" | head -n 1)
      refuse=$(sed -n 's/^# fake: hup-late-rejected //p' "$panel" | head -n 1)
      if [ -n "$delay" ]; then
        # Answers after <delay> seconds, from the background, so this shell
        # keeps handling signals meanwhile.
        (
          sleep "$delay" >/dev/null 2>&1
          echo "Servers ready"
        ) &
        late=$!
      elif [ -n "$refuse" ]; then
        (
          sleep "$refuse" >/dev/null 2>&1
          echo "Reload rejected; current servers retained: fake late"
        ) &
        late=$!
      elif has hup-retained; then
        echo "Reload rejected; current servers retained: fake"
      elif has hup-slow-retained; then
        # Time for a test to break something before the answer.
        sleep 0.5
        echo "Reload rejected; current servers retained: fake"
      elif has hup-restored; then
        echo "Reload rejected; previous servers restored: fake"
      elif has hup-slow-fatal; then
        sleep 0.5
        echo "shoes: Reload activation failed: fake; rollback failed: fake; shutdown: ()" >&2
        exit 1
      elif has hup-fatal; then
        echo "shoes: Reload activation failed: fake; rollback failed: fake; shutdown: ()" >&2
        exit 1
      elif has hup-silent; then
        :
      else
        echo "Servers ready"
      fi
    }
    sleeper=
    on_term() {
      [ -n "$sleeper" ] && kill "$sleeper" 2>/dev/null
      [ -n "$late" ] && kill "$late" 2>/dev/null
      exit 0
    }
    trap on_hup HUP
    trap on_term TERM
    if has start-crash; then
      echo "shoes: fake start failure" >&2
      exit 1
    fi
    echo "Servers ready"
    # One process that keeps handling HUP: `wait` returns when a trap fires.
    # The sleeper's output goes nowhere so it never holds our pipes open.
    while :; do
      sleep 1 >/dev/null 2>&1 &
      sleeper=$!
      wait "$sleeper"
    done
    ;;
  *)
    echo "fake-shoes: unknown FAKE_SHOES_MODE '$mode'" >&2
    exit 2
    ;;
esac
