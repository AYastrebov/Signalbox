#!/bin/sh
# Stand-in for the shoes binary, driven by FAKE_SHOES_MODE.
# As shoes 0.3.8: `-V` prints one line, `--version` three.
if [ "$1" = "-V" ]; then
  # Run through a symlink named shoes-version-hang, the probe never answers.
  if [ "${0##*/}" = "shoes-version-hang" ]; then
    exec sleep 100000
  fi
  echo "shoes 0.3.8"
  exit 0
fi
if [ "$1" = "--version" ]; then
  echo "shoes 0.3.8"
  echo "target: x86_64-unknown-linux-musl"
  echo "compiler: rustc 1.100.0 (0ef1bc386 2026-11-09)"
  exit 0
fi
# Tests that run in parallel pass the mode as $1 instead of the environment.
mode="${FAKE_SHOES_MODE:-$1}"
# Run through a symlink named shoes-<mode> (tests make these instead of writing
# wrapper scripts, which races with other threads' forks: ETXTBSY), the mode is
# the link's name.
case "${0##*/}" in
  shoes-generate-*) mode="${0##*/}"; mode="${mode#shoes-}" ;;
esac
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
  panic)
    # Ready, then gone by a panic, as Rust tells it, quoting $2.
    echo "Servers ready"
    echo "[2026-12-15T16:47:27.432 ERROR shoes::tcp] before it" >&2
    sleep 0.1
    echo "" >&2
    echo "thread 'main' (4242) panicked at src/fake.rs:1:2:" >&2
    echo "fake panic${2:+ $2}" >&2
    echo "note: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace" >&2
    exit 101
    ;;
  pwd)
    # Where the supervisor started it.
    echo "cwd=$(pwd -P)"
    echo "Servers ready"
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
    # shoes logs everything, INFO included, to stderr.
    echo "INFO shoes: starting servers" >&2
    sleep 0.1
    echo "Servers ready"
    sleep 0.1
    echo "INFO shoes: listening on 127.0.0.1:19090" >&2
    exec sleep 100000
    ;;
  orphan-pipes)
    # Exits at once, leaving a sleeper that holds both pipes open.
    sleep 100000 &
    echo "grandchild=$!"
    echo "shoes: fake exit" >&2
    exit 3
    ;;
  group)
    # Ready, with a sleeper that ignores nothing but holds no pipes; only a
    # signal to the whole group reaches it.
    sleep 100000 >/dev/null 2>&1 &
    echo "grandchild=$!"
    echo "Servers ready"
    wait
    ;;
  term-flood)
    # On SIGTERM, prints far more than a pipe holds, then exits 0: it only
    # gets there if its output is read during the TERM grace.
    on_term() {
      i=0
      while [ "$i" -lt 4000 ]; do
        echo "flushing $i ................................................"
        i=$((i + 1))
      done
      echo "bye"
      exit 0
    }
    trap on_term TERM
    echo "Servers ready"
    while :; do
      sleep 1 >/dev/null 2>&1 &
      wait $!
    done
    ;;
  badutf8)
    printf 'x\377y\n'
    echo "Servers ready"
    exec sleep 100000
    ;;
  check)
    # check <main> <panel>: a dry run of the candidate panel file.
    panel="$3"
    # `# fake: check-uncached <file>`: as shoes 0.3.7 with a remote rule
    # source (anything naming `bootstrap_url`) whose cache <file> is missing.
    cache=$(sed -n 's/^# fake: check-uncached //p' "$panel" | head -n 1)
    if [ -n "$cache" ] && [ ! -e "$cache" ] && grep -q 'bootstrap_url' "$panel"; then
      echo "shoes: Could not validate config files [\"$panel\"]: rule source group lists: rule source $cache: remote cache unavailable; offline checks never download; daemon startup can fetch missing caches: No such file or directory (os error 2)" >&2
      exit 1
    fi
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
    unprompted=
    # `# fake: reload-unprompted <seconds>`: that much after starting and
    # after each SIGHUP's answer, reload on its own as shoes 0.3.7 does when
    # a remote rule source refreshes: a `Servers ready`, then a rejection.
    reload_unprompted() {
      after=$(sed -n 's/^# fake: reload-unprompted //p' "$panel" | head -n 1)
      [ -n "$after" ] || return 0
      (
        sleep "$after" >/dev/null 2>&1
        echo "Servers ready"
        echo "Reload rejected; current servers retained: fake unprompted" >&2
      ) &
      unprompted=$!
    }
    on_hup() {
      hups=$((hups + 1))
      echo "$hups" > "$panel.hups"
      # `# fake: log <line>`: logs that line on the way.
      sed -n 's/^# fake: log //p' "$panel" >&2
      delay=$(sed -n 's/^# fake: hup-late //p' "$panel" | head -n 1)
      refuse=$(sed -n 's/^# fake: hup-late-rejected //p' "$panel" | head -n 1)
      download=$(sed -n 's/^# fake: hup-download //p' "$panel" | head -n 1)
      # `# fake: hup-own-first`: a reload of its own was under way, read
      # from the old file: its `Servers ready` comes first, then this
      # SIGHUP's answer.
      if has hup-own-first; then
        echo "Servers ready"
        sleep 0.3
      fi
      if [ -n "$download" ]; then
        # `# fake: hup-download <seconds> <file>`: downloads for that long,
        # saves the cache <file>, then answers.
        (
          sleep "${download%% *}" >/dev/null 2>&1
          : > "${download#* }"
          echo "Servers ready"
        ) &
        late=$!
      elif [ -n "$delay" ]; then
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
      reload_unprompted
    }
    sleeper=
    on_term() {
      [ -n "$sleeper" ] && kill "$sleeper" 2>/dev/null
      [ -n "$late" ] && kill "$late" 2>/dev/null
      [ -n "$unprompted" ] && kill "$unprompted" 2>/dev/null
      exit 0
    }
    trap on_hup HUP
    trap on_term TERM
    if has start-crash; then
      echo "shoes: fake start failure" >&2
      exit 1
    fi
    echo "Servers ready"
    reload_unprompted
    # One process that keeps handling HUP: `wait` returns when a trap fires.
    # The sleeper's output goes nowhere so it never holds our pipes open.
    while :; do
      sleep 1 >/dev/null 2>&1 &
      sleeper=$!
      wait "$sleeper"
    done
    ;;
  generate-reality-keypair)
    # The generators are modes named after the shoes subcommand, so the fake
    # answers them when the hub runs `<bin> generate-...` directly. The
    # sample values are shaped like shoes' (base64url, no padding).
    echo "--------------------------------------------------------------------------------"
    echo "REALITY private key: BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA"
    echo "REALITY public key: CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA"
    echo "--------------------------------------------------------------------------------"
    exit 0
    ;;
  generate-reality-mldsa65-keypair)
    echo "mldsa65_seed: DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA"
    # 1952 bytes, the verification key length.
    printf 'mldsa65_verify: %s\n' "$(printf '%02603d' 0 | tr 0 A)"
    exit 0
    ;;
  generate-shadowsocks-2022-password)
    # generate-shadowsocks-2022-password <cipher>
    case "$2" in
      2022-blake3-aes-128-gcm | 2022-blake3-aes-256-gcm | 2022-blake3-chacha20-poly1305 | 2022-blake3-chacha20-ietf-poly1305)
        echo "--------------------------------------------------------------------------------"
        echo "Cipher: $2"
        # The cipher's key length: 16 bytes for aes-128, else 32.
        case "$2" in
          *aes-128*) echo "Password: AAAAAAAAAAAAAAAAAAAAAA==" ;;
          *) echo "Password: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" ;;
        esac
        echo "--------------------------------------------------------------------------------"
        exit 0
        ;;
      *)
        echo "Unknown cipher: $2" >&2
        exit 1
        ;;
    esac
    ;;
  generate-vless-user-id)
    echo "--------------------------------------------------------------------------------"
    echo "VLESS/VMESS User ID: 6f1c2d3e-4a5b-4c7d-8e9f-0a1b2c3d4e5f"
    echo "--------------------------------------------------------------------------------"
    exit 0
    ;;
  generate-vless-encryption)
    # Echoes its options into the strings so tests can see what was passed.
    shift
    opts="$*"
    opts=$(echo "$opts" | tr ' ' '_')
    echo "encryption: mlkem768x25519plus.native.0rtt.PUBLICKEY$opts"
    echo "decryption: mlkem768x25519plus.native.600s.PRIVATEKEY$opts"
    exit 0
    ;;
  generate-hang)
    # Never answers; `exec` keeps one process so a timeout kill ends it.
    exec sleep 100000
    ;;
  generate-garbage)
    # Exit 0 with output no parser accepts, quoting a key-like value.
    echo "oops: LEAKEDPRIVATEKEYLEAKEDPRIVATEKEYLEAKED0123456789"
    exit 0
    ;;
  generate-fail)
    echo "VLESS encryption generation failed: fake LEAKEDPRIVATEKEYLEAKEDPRIVATEKEYLEAKED0123456789" >&2
    exit 1
    ;;
  *)
    echo "fake-shoes: unknown FAKE_SHOES_MODE '$mode'" >&2
    exit 2
    ;;
esac
