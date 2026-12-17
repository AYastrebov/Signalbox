#!/bin/sh
set -eu

# First start: create the config, database and admin account. init prints the
# panel URL and the one-time admin password to the container log.
if [ ! -f /var/lib/signalbox/signalbox.toml ]; then
  signalbox init --config-dir /etc/signalbox --shoes-bin /usr/local/bin/shoes
fi

exec signalbox serve
