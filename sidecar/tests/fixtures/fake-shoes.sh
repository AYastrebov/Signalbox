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
  *)
    echo "fake-shoes: unknown FAKE_SHOES_MODE '$mode'" >&2
    exit 2
    ;;
esac
