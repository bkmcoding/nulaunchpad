#!/bin/sh
set -eu

# launchd runs this; it is not a daemon of its own. It loads the private
# gateway.env, refuses to start on a stock Caddy, and execs the pinned,
# plugin-enabled binary that the installer placed in bin/.
#
# Override GATEWAY_HOME (or the three paths individually) to run an out-of-tree
# copy; the LaunchAgent template sets GATEWAY_HOME explicitly.
GATEWAY_HOME="${GATEWAY_HOME:-$HOME/Library/Application Support/NuLaunchpad/gateway}"
ENV_FILE="${GATEWAY_ENV_FILE:-$GATEWAY_HOME/gateway.env}"
CADDYFILE="${GATEWAY_CADDYFILE:-$GATEWAY_HOME/Caddyfile}"
CADDY_BIN="${CADDY_BIN:-$GATEWAY_HOME/bin/caddy}"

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

if [ -z "${CLIENT_A_BCRYPT_HASH:-}" ] || [ -z "${CLIENT_B_BCRYPT_HASH:-}" ]; then
  echo "error: CLIENT_A_BCRYPT_HASH and CLIENT_B_BCRYPT_HASH must both be set in $ENV_FILE" >&2
  exit 1
fi
case "${CLIENT_A_BCRYPT_HASH}${CLIENT_B_BCRYPT_HASH}" in
  *REPLACE_WITH*)
    echo "error: replace the placeholder hashes in $ENV_FILE" >&2
    exit 1
    ;;
esac

if [ ! -x "$CADDY_BIN" ]; then
  echo "error: $CADDY_BIN is missing; install the binary built by build.sh" >&2
  exit 1
fi

# The stock binary has no rate_limit directive and the Caddyfile will not load.
if ! "$CADDY_BIN" list-modules 2>/dev/null | grep -qx 'http.handlers.rate_limit'; then
  echo "error: $CADDY_BIN has no rate_limit module; build it with deploy/gateway/caddy/build.sh" >&2
  exit 1
fi

exec "$CADDY_BIN" run --config "$CADDYFILE" --adapter caddyfile
