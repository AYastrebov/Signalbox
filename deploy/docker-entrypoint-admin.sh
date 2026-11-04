#!/bin/sh
set -eu

# First start: create the config, database and admin account. init prints the
# panel URL and the one-time admin password to the container log.
if [ ! -f /var/lib/shoes-admin/shoes-admin.toml ]; then
  shoes-admin init --config-dir /etc/shoes --shoes-bin /usr/local/bin/shoes
fi

exec shoes-admin serve
