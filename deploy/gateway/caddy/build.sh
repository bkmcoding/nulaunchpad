#!/usr/bin/env bash
set -euo pipefail

usage() {
	cat <<'EOF'
Usage: deploy/gateway/caddy/build.sh <output-path>

Builds Caddy with the rate_limit HTTP handler from
github.com/mholt/caddy-ratelimit. The stock Caddy binary does not include that
module, so the production Caddyfile fails to load without this build.

Environment:
  CADDY_VERSION              Caddy release to build (default: v2.11.9)
  CADDY_RATELIMIT_VERSION    Module release to pin (default: v0.1.0)
  XCADDY_BIN                 xcaddy binary to use (default: xcaddy)

Requirements: a Go toolchain and xcaddy on PATH:
  go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest
EOF
}

if [[ $# -ne 1 ]]; then
	usage
	exit 2
fi

output=$1
if [[ -z "$output" ]]; then
	printf 'An output path is required.\n' >&2
	exit 2
fi

caddy_version=${CADDY_VERSION:-v2.11.9}
ratelimit_version=${CADDY_RATELIMIT_VERSION:-v0.1.0}
xcaddy_bin=${XCADDY_BIN:-xcaddy}

if ! command -v "$xcaddy_bin" >/dev/null 2>&1; then
	printf 'xcaddy was not found. Install it with:\n' >&2
	printf '  go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest\n' >&2
	exit 1
fi
if ! command -v go >/dev/null 2>&1; then
	printf 'Go is required to build Caddy with a plugin.\n' >&2
	exit 1
fi

"$xcaddy_bin" build "$caddy_version" \
	--with "github.com/mholt/caddy-ratelimit@$ratelimit_version" \
	--output "$output"

if ! "$output" list-modules 2>/dev/null | grep -qx 'http.handlers.rate_limit'; then
	printf 'The built binary does not contain http.handlers.rate_limit.\n' >&2
	exit 1
fi

printf '\nBuilt %s with http.handlers.rate_limit (%s).\n' "$output" "$ratelimit_version"
printf 'Validate the gateway config with:\n'
printf '  %s validate --config deploy/gateway/caddy/Caddyfile --adapter caddyfile\n' "$output"
