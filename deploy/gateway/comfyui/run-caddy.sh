#!/bin/sh
set -eu

ENV_FILE="${COMFYUI_ENV_FILE:-/Users/Shared/nulaunchpad/comfyui/comfyui.env}"
CADDYFILE="${COMFYUI_CADDYFILE:-/opt/nulaunchpad/comfyui/Caddyfile}"

if [ ! -r "$ENV_FILE" ]; then
  echo "error: cannot read $ENV_FILE" >&2
  exit 1
fi
if [ ! -r "$CADDYFILE" ]; then
  echo "error: cannot read $CADDYFILE" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

if [ -z "${COMFYUI_BCRYPT_HASH:-}" ]; then
  echo "error: COMFYUI_BCRYPT_HASH is not set in $ENV_FILE" >&2
  exit 1
fi
case "$COMFYUI_BCRYPT_HASH" in
  *REPLACE_WITH*)
    echo "error: replace the placeholder COMFYUI_BCRYPT_HASH in $ENV_FILE" >&2
    exit 1
    ;;
esac

if [ -n "${CADDY_BIN:-}" ]; then
  :
elif [ -x /opt/homebrew/bin/caddy ]; then
  CADDY_BIN=/opt/homebrew/bin/caddy
elif [ -x /usr/local/bin/caddy ]; then
  CADDY_BIN=/usr/local/bin/caddy
else
  echo "error: set CADDY_BIN or install caddy in /opt/homebrew/bin or /usr/local/bin" >&2
  exit 1
fi

exec "$CADDY_BIN" run --config "$CADDYFILE" --adapter caddyfile
