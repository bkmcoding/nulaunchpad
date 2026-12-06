#!/usr/bin/env bash
#
# deploy.sh — publish the OpenAI edge for the LiteLLM gateway.
#
#   ./deploy.sh            provision, deploy, upload secrets, smoke test
#   ./deploy.sh --check    preflight and account check, no changes
#
# Environment:
#   CF_API_TOKEN      Cloudflare token for the account that owns the zone:
#                     Workers Scripts:Edit, Workers Routes:Edit, DNS:Edit,
#                     Zone:Read, Access: Apps and Policies:Edit,
#                     Access: Service Tokens:Edit.
#                     Without it only the deploy runs; DNS, the service token and
#                     its policy must already exist.
#   GATEWAY_HOST      default llm-api.bkmcoding.com (must differ from the origin)
#   GATEWAY_ZONE      default bkmcoding.com
#   GATEWAY_ORIGIN    default https://llm.bkmcoding.com
#   EDGE_ENV_FILE     default .local/openai-edge.env; holds the Access token
#   LITELLM_KEY       optional sk-... key used for the smoke test
#   WRANGLER          default "npx --yes wrangler@4.171.0" (pinned: this runs
#                     with CLOUDFLARE_API_TOKEN in the environment)
#   GATEWAY_SKIP_PROVISION=1   deploy only, even with CF_API_TOKEN set

set -euo pipefail
cd "$(dirname "$0")"

# The Access token file lives in the ignored .local/ of the repository root.
ROOT=$PWD
while [ "$ROOT" != "/" ] && [ ! -d "$ROOT/.git" ]; do ROOT=$(dirname "$ROOT"); done
[ -d "$ROOT/.git" ] || ROOT=$PWD

HOST=${GATEWAY_HOST:-llm-api.bkmcoding.com}
ZONE=${GATEWAY_ZONE:-bkmcoding.com}
ORIGIN=${GATEWAY_ORIGIN:-https://llm.bkmcoding.com}
ORIGIN_HOST=${ORIGIN#*://}
ORIGIN_HOST=${ORIGIN_HOST%%/*}
ENV_FILE=${EDGE_ENV_FILE:-$ROOT/.local/openai-edge.env}
# Pinned, not @4: a floating major resolves at deploy time and would execute an
# unreviewed release with the account token from CF_API_TOKEN.
WRANGLER=${WRANGLER:-npx --yes wrangler@4.171.0}
# The zone, this Worker and its route live in this account. Any other account
# has no zone to route the hostname, so a deploy there publishes a second Worker
# that never sees traffic and still reports success - see README.md, "Which
# account owns the route". Change this line only if the zone itself moves.
ACCOUNT=ae27c0d0074ef5a23af68a7a48f999e0
MODE=${1:-deploy}

fail() { printf 'deploy: %s\n' "$1" >&2; exit 1; }
step() { printf '\n== %s\n' "$1"; }

# Wrangler deploys into whichever account the credential resolves to. Pin the
# one that owns the zone, and stop rather than publish a Worker with no route to
# serve it.
require_account() {
    if [ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] && [ "$CLOUDFLARE_ACCOUNT_ID" != "$ACCOUNT" ]; then
        fail "CLOUDFLARE_ACCOUNT_ID ends ${CLOUDFLARE_ACCOUNT_ID: -8}; the zone and this Worker live in account $ACCOUNT"
    fi
    # wrangler's own account_id outranks CLOUDFLARE_ACCOUNT_ID, so the export
    # below cannot correct a pin in this file.
    pinned=$(sed -n 's/^[[:space:]]*account_id[[:space:]]*=[[:space:]]*"\(.*\)"/\1/p' wrangler.toml | head -1)
    if [ -n "$pinned" ] && [ "$pinned" != "$ACCOUNT" ]; then
        fail "wrangler.toml pins account_id ${pinned:0:8}...; the zone and this Worker live in $ACCOUNT"
    fi

    # Every account this credential can reach: the token's own list, or the
    # login's memberships as wrangler prints them. One test on that text is
    # enough - the id either appears or it does not.
    if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
        reachable=$(curl -sS --max-time 20 'https://api.cloudflare.com/client/v4/accounts?per_page=50' \
            -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" 2>/dev/null || true)
        case "$reachable" in
            '' | *'"success":false'*)
                fail 'Cloudflare rejected CLOUDFLARE_API_TOKEN; check the token before deploying'
                ;;
        esac
    else
        reachable=$($WRANGLER whoami 2>/dev/null || true)
        [ -n "$reachable" ] \
            || fail 'no Cloudflare account for this credential: run "wrangler login", or set CF_API_TOKEN'
    fi

    case "$reachable" in
        *"$ACCOUNT"*) ;;
        *) fail "this credential cannot reach account $ACCOUNT, so wrangler would deploy into another one with no zone to route $HOST (see 'Which account owns the route' in README.md)" ;;
    esac

    export CLOUDFLARE_ACCOUNT_ID=$ACCOUNT
    printf 'account : %s\n' "$ACCOUNT"
}

# Reuse the service token from an earlier run, if this checkout has it.
if [ -f "$ENV_FILE" ]; then
    set -a
    . "$ENV_FILE"
    set +a
fi

[ -f worker.mjs ] || fail 'worker.mjs is missing'
[ -f wrangler.toml ] || fail 'wrangler.toml is missing'
[ -f provision.mjs ] || fail 'provision.mjs is missing'
command -v node >/dev/null 2>&1 || fail 'node is required'
command -v npx >/dev/null 2>&1 || fail 'npx is required'
command -v curl >/dev/null 2>&1 || fail 'curl is required'

ROUTE=$(sed -n 's/^pattern = "\(.*\)"/\1/p' wrangler.toml | head -1)
[ -n "$ROUTE" ] || fail 'wrangler.toml has no [[routes]] pattern'
case "$ROUTE" in
    "$HOST"/*) ;;
    *) fail "wrangler.toml routes $ROUTE but GATEWAY_HOST is $HOST; edit wrangler.toml first" ;;
esac
case "$HOST" in
    "$ORIGIN_HOST" | "$ORIGIN_HOST"/*)
        fail 'the Worker hostname must differ from GATEWAY_ORIGIN, or the Worker calls itself'
        ;;
esac
case "$HOST" in
    *".$ZONE") ;;
    *) fail "GATEWAY_HOST $HOST is not inside GATEWAY_ZONE $ZONE" ;;
esac

# Wrangler reads CLOUDFLARE_API_TOKEN; keep CF_API_TOKEN as the single input,
# and settle it before the account check reads it.
if [ -n "${CF_API_TOKEN:-}" ] && [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
    export CLOUDFLARE_API_TOKEN=$CF_API_TOKEN
fi

step preflight
printf 'route   : %s\n' "$ROUTE"
printf 'origin  : %s\n' "$ORIGIN"
printf 'token   : %s\n' "$([ -n "${CF_API_TOKEN:-}" ] && echo 'CF_API_TOKEN (provision + deploy)' || echo 'none (deploy only)')"
printf 'secrets : CF_ACCESS_CLIENT_ID=%s CF_ACCESS_CLIENT_SECRET=%s\n' \
    "$([ -n "${CF_ACCESS_CLIENT_ID:-}" ] && echo present || echo missing)" \
    "$([ -n "${CF_ACCESS_CLIENT_SECRET:-}" ] && echo present || echo missing)"
require_account

if [ "$MODE" = "--check" ]; then
    printf '\npreflight ok; nothing was changed\n'
    exit 0
fi

if [ -n "${GATEWAY_SKIP_PROVISION:-}" ]; then
    step provision
    printf 'skipped: GATEWAY_SKIP_PROVISION is set\n'
elif [ -n "${CF_API_TOKEN:-}" ]; then
    step provision
    GATEWAY_HOST="$HOST" GATEWAY_ZONE="$ZONE" GATEWAY_ORIGIN="$ORIGIN" \
        EDGE_ENV_FILE="$ENV_FILE" node provision.mjs
    set -a
    . "$ENV_FILE"
    set +a
else
    step provision
    printf 'skipped: no CF_API_TOKEN; DNS, the service token and its policy must already exist\n'
fi

[ -n "${CF_ACCESS_CLIENT_ID:-}" ] && [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ] \
    || fail 'set CF_API_TOKEN, or export CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET'

export CI=1

step deploy
$WRANGLER deploy

step secrets
printf '%s' "$CF_ACCESS_CLIENT_ID" | $WRANGLER secret put CF_ACCESS_CLIENT_ID
printf '%s' "$CF_ACCESS_CLIENT_SECRET" | $WRANGLER secret put CF_ACCESS_CLIENT_SECRET

if [ -n "${LITELLM_KEY:-}" ]; then
    step smoke
    tmp=$(mktemp)
    trap 'rm -f "$tmp"' EXIT
    # A freshly minted Access service token takes a few seconds to reach the
    # edge, so a 403 is retried before it is read as a real rejection.
    attempt=1
    while :; do
        code=$(curl -sS -o "$tmp" -w '%{http_code}' --max-time 30 \
            "https://$HOST/v1/models" -H "Authorization: Bearer $LITELLM_KEY") || code=000
        [ "$code" = 403 ] && [ "$attempt" -lt 7 ] || break
        printf 'waiting for Access to accept the service token (%s/6)\n' "$attempt"
        attempt=$((attempt + 1))
        sleep 10
    done
    printf '%s /v1/models -> HTTP %s\n' "$HOST" "$code"
    printf 'body: %s\n' "$(tr -d '\r' <"$tmp" | tr '\n' ' ' | cut -c1-200)"
    case "$code" in
        200) printf 'ok: edge, Access and LiteLLM all accepted the request\n' ;;
        401) printf 'LiteLLM rejected the key, or the header was not a Bearer key\n' ;;
        403) printf 'Access still rejects the service token after 60s: check the policy and the uploaded secrets\n' ;;
        500) printf 'Worker misconfigured: the Access service token secrets are missing\n' ;;
        *) printf 'unexpected status; inspect the Worker with: %s tail\n' "$WRANGLER" ;;
    esac
else
    step smoke
    printf 'skipped: set LITELLM_KEY to probe https://%s/v1/models\n' "$HOST"
fi
