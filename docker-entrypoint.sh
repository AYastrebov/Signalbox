#!/bin/sh
set -e

# Runtime config from env vars
export PANEL_API_URL="${PANEL_API_URL:-}"
export PANEL_AUTH_MODE="${PANEL_AUTH_MODE:-}"
export PANEL_BASE_PATH="${PANEL_BASE_PATH:-/}"
export PANEL_PORT="${PANEL_PORT:-80}"

# Generate config.json from template
envsubst < /etc/nginx/templates/config.json.template > /usr/share/nginx/html/config.json

# Substitute env vars into nginx.conf
envsubst '\${PANEL_PORT}' < /etc/nginx/nginx.conf > /tmp/nginx.conf
mv /tmp/nginx.conf /etc/nginx/nginx.conf

exec "$@"
