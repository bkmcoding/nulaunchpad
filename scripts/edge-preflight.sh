#!/usr/bin/env bash
#
# edge-preflight.sh — check the caller-key cutover before redeploying the edge.
#
# The chat, embeddings and model routes forward the caller's own LiteLLM key
# instead of a Caddy Basic credential, and /api/v0/models is served from LM
# Studio behind the edge's key check. This walks the path a client takes and
# names the layer that is wrong.
#
# Usage, on a gateway host that has a proxy origin:
#   LITELLM_KEY=sk-... scripts/edge-preflight.sh
#
# Usage, on a host whose tunnel reaches LiteLLM directly (no Caddy):
#   SKIP_EDGE=0 LITELLM_KEY=sk-... scripts/edge-preflight.sh
#   The origin layers are skipped; /api/v0/models cannot work without a proxy,
#   because LiteLLM does not serve that path.
#
# Environment:
#   LITELLM_KEY     a client (virtual) key: the credential the cutover is about
#   LITELLM_URL     default http://127.0.0.1:4000
#   CADDY_URL       default http://127.0.0.1:18080 (the origin, loopback only)
#   EDGE_URL        default https://llm-api.bkmcoding.com
#   EDGE_ENV_FILE   default <repo>/.local/openai-edge.env, holding
#                   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET for EDGE_URL
#   SKIP_EDGE=1     check only the origin, before the Worker is deployed
#
# Layers that need a key are SKIPped when it is unset, not failed.
# Exit: 0 when every layer passed or was skipped, 1 on the first failure.

set -uo pipefail
cd "$(dirname "$0")/.."

ROOT=$PWD
LITELLM_URL=${LITELLM_URL:-http://127.0.0.1:4000}
CADDY_URL=${CADDY_URL:-http://127.0.0.1:18080}
EDGE_URL=${EDGE_URL:-https://llm-api.bkmcoding.com}
EDGE_ENV_FILE=${EDGE_ENV_FILE:-$ROOT/.local/openai-edge.env}
LITELLM_KEY=${LITELLM_KEY:-}
SKIP_EDGE=${SKIP_EDGE:-0}
OUT=/tmp/edge-preflight.out

passed=0
skipped=0

pass() { passed=$((passed + 1)); printf 'PASS  %s — %s\n' "$1" "$2"; }
skip() { skipped=$((skipped + 1)); printf 'SKIP  %s — %s\n' "$1" "$2"; }
fail() {
    printf 'FAIL  %s — %s\n' "$1" "$2" >&2
    printf '      fix: %s\n' "$3" >&2
    printf '\ncutover not ready: layer "%s" failed (%d passed, %d skipped)\n' "$1" "$passed" "$skipped" >&2
    exit 1
}

# code <timeout> <curl args...> -> writes the body to $OUT, prints the status
code() {
    local timeout=$1
    shift
    curl -s -o "$OUT" -w '%{http_code}' --max-time "$timeout" "$@" 2>/dev/null
}

# ---- 0. is there a proxy origin in front of LiteLLM? --------------------------
ORIGIN_OK=1
if ! curl -s -o /dev/null --max-time 4 "$CADDY_URL/health" 2>/dev/null; then
    ORIGIN_OK=0
    skip 'proxy origin' "nothing answers at $CADDY_URL, so /api/v0/models has nowhere to go"
else
    pass 'proxy origin' "$CADDY_URL/health answers"
fi

# ---- 1. LiteLLM is up ----------------------------------------------------------
readiness=$(code 5 "$LITELLM_URL/health/readiness")
[ "$readiness" = 200 ] \
    || fail 'LiteLLM readiness' "HTTP ${readiness:-no response}" \
        'start LiteLLM and read its log'
pass 'LiteLLM readiness' "$LITELLM_URL/health/readiness 200"

if [ -z "$LITELLM_KEY" ]; then
    skip 'client key layers' 'set LITELLM_KEY to a LiteLLM virtual key'
else
    # ---- 2. LiteLLM accepts the client key ------------------------------------
    key_code=$(code 10 -H "Authorization: Bearer $LITELLM_KEY" "$LITELLM_URL/v1/models")
    [ "$key_code" = 200 ] \
        || fail 'LiteLLM client key' "HTTP ${key_code:-no response} from $LITELLM_URL/v1/models" \
            'use a LiteLLM virtual key (Admin UI -> Virtual Keys); a Caddy Basic credential or a placeholder will not work'
    pass 'LiteLLM client key' 'the key is a real LiteLLM key'

    # ---- 3. the origin forwards the Bearer ------------------------------------
    if [ "$ORIGIN_OK" = 0 ]; then
        skip 'origin /v1/models' 'no proxy origin; the tunnel reaches LiteLLM directly'
        skip 'origin /api/v0/models' 'no proxy origin, so the inventory path does not exist'
    else
        origin_code=$(code 10 -H "Authorization: Bearer $LITELLM_KEY" "$CADDY_URL/v1/models")
        case "$origin_code" in
            200) pass 'origin /v1/models' 'the Bearer reaches LiteLLM through the proxy' ;;
            401) fail 'origin /v1/models' 'the proxy answered 401' \
                     'the gateway Caddyfile still requires basic_auth: install the updated one and reload' ;;
            *)   fail 'origin /v1/models' "HTTP ${origin_code:-no response}" \
                     'check the proxy and the LiteLLM health check it uses (/health/readiness)' ;;
        esac

        # ---- 4. the origin serves LM Studio's inventory ----------------------
        origin_inventory=$(code 10 -H "Authorization: Bearer $LITELLM_KEY" "$CADDY_URL/api/v0/models")
        if [ "$origin_inventory" = 200 ]; then
            summary=$(python3 -c 'import json; d=json.load(open("/tmp/edge-preflight.out")); m=d.get("data", []); print(f"{len(m)} model(s), {sum(1 for x in m if x.get(\"state\"))} with a state")' 2>/dev/null)
            [ -n "${summary:-}" ] \
                && pass 'origin /api/v0/models' "200, $summary" \
                || fail 'origin /api/v0/models' 'HTTP 200 but the body is not a model list' \
                        'check the /api/v0/models matcher and that it points at LM Studio'
        else
            fail 'origin /api/v0/models' "HTTP ${origin_inventory:-no response}" \
                'install the @lmstudio matcher from the Caddyfile and reload; LM Studio must listen on 127.0.0.1:1234'
        fi
    fi

    # ---- 5. the public edge ---------------------------------------------------
    if [ "$SKIP_EDGE" = 1 ]; then
        skip 'edge' 'SKIP_EDGE=1, checking the origin only'
    else
        if [ -f "$EDGE_ENV_FILE" ]; then
            set -a
            # shellcheck disable=SC1090
            . "$EDGE_ENV_FILE"
            set +a
        fi

        edge_auth=(-H "Authorization: Bearer $LITELLM_KEY")
        [ -n "${CF_ACCESS_CLIENT_ID:-}" ] && edge_auth+=(-H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID")
        [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ] && edge_auth+=(-H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET")

        edge_models=$(code 20 "${edge_auth[@]}" "$EDGE_URL/v1/models")
        [ "$edge_models" = 200 ] \
            || fail 'edge /v1/models' "HTTP ${edge_models:-no response}" \
                'redeploy the Worker with deploy.sh; 401 means the key was refused, 502 that the origin is unreachable'
        pass 'edge /v1/models' 'HTTP 200'

        edge_inventory=$(code 20 "${edge_auth[@]}" "$EDGE_URL/api/v0/models")
        case "$edge_inventory" in
            200) loaded=$(python3 -c 'import json; d=json.load(open("/tmp/edge-preflight.out")); print(" ".join(m["id"] for m in d.get("data", []) if m.get("state") == "loaded"))' 2>/dev/null)
                 pass 'edge /api/v0/models' "HTTP 200, loaded: ${loaded:-none}" ;;
            401) fail 'edge /api/v0/models' 'the key was refused for the inventory check' \
                     'use a key LiteLLM will answer /v1/models for; check /key/list' ;;
            404) fail 'edge /api/v0/models' 'HTTP 404: the deployed Worker has no inventory route' \
                     'redeploy the Worker with deploy.sh' ;;
            502) fail 'edge /api/v0/models' 'HTTP 502: the edge could not confirm the key or reach the origin' \
                     'make the origin layers pass first, then redeploy' ;;
            *)   fail 'edge /api/v0/models' "HTTP ${edge_inventory:-no response}" \
                     'inspect the Worker with wrangler tail' ;;
        esac
    fi
fi

rm -f "$OUT"
printf '\ncutover ready: %d layer(s) passed, %d skipped\n' "$passed" "$skipped"
