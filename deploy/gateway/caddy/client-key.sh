#!/usr/bin/env bash
set -euo pipefail

usage() {
	cat <<'EOF'
Usage: deploy/gateway/caddy/client-key.sh generate|rotate client-a|client-b

Generates a new random Basic key and the Caddy bcrypt hash for a gateway
client. The plaintext key is printed once for transfer to the client; the hash
is printed as a gateway.env line. This script does not modify files, restart
Caddy, or deploy anything.

Environment:
  CADDY_BIN    Caddy binary to use (default: caddy)
  BCRYPT_COST  bcrypt cost passed to Caddy (default: 12)
EOF
}

if [[ $# -ne 2 ]]; then
	usage
	exit 2
fi

action=$1
client=$2

case "$action" in
	generate|rotate) ;;
	*)
		printf 'Unknown action: %s\n' "$action" >&2
		usage
		exit 2
		;;
esac

case "$client" in
	client-a)
		env_name=CLIENT_A_BCRYPT_HASH
		permissions='transcription and speech; chat/models use a LiteLLM key'
		;;
	client-b)
		env_name=CLIENT_B_BCRYPT_HASH
		permissions='speech only'
		;;
	*)
		printf 'Unknown gateway client: %s\n' "$client" >&2
		usage
		exit 2
		;;
esac

caddy_bin=${CADDY_BIN:-caddy}
if ! command -v "$caddy_bin" >/dev/null 2>&1 && [[ ! -x "$caddy_bin" ]]; then
	printf 'Caddy was not found. Set CADDY_BIN to the Caddy binary.\n' >&2
	exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
	printf 'openssl is required to generate the client key.\n' >&2
	exit 1
fi
case "${BCRYPT_COST:-12}" in
	''|*[!0-9]*)
		printf 'BCRYPT_COST must be a number.\n' >&2
		exit 2
		;;
esac

key=$(openssl rand -base64 32 | tr -d '\r\n')
if [[ -z "$key" ]]; then
	printf 'Key generation returned an empty value.\n' >&2
	exit 1
fi

hash=$(printf '%s' "$key" | "$caddy_bin" hash-password --bcrypt-cost "${BCRYPT_COST:-12}")
if [[ -z "$hash" ]]; then
	printf 'Caddy returned an empty password hash.\n' >&2
	exit 1
fi

printf 'Gateway client: %s\n' "$client"
printf 'Permissions: %s\n\n' "$permissions"
printf 'Plaintext Basic key (store in a password manager; do not commit):\n%s\n\n' "$key"
printf 'Add or replace this line in the private gateway.env:\n%s=%s\n' \
	"$env_name" "'$hash'"

if [[ "$action" == rotate ]]; then
	cat <<'EOF'

Rotation checklist:
  1. Put the new hash in gateway.env and give the new plaintext key to the client.
  2. Restart the Caddy service so the new environment is loaded.
  3. Verify the new key and confirm the old key now returns 401.
  4. Remove the old key from the client and revoke it in your secret manager.

The restart is the cutover; the old key stops working when Caddy reloads its
environment. Schedule a short window if clients cannot refresh immediately.
EOF
fi
