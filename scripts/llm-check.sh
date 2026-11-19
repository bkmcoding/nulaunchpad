#!/usr/bin/env bash
# Smoke-check the LiteLLM + LM Studio stack from a client's point of view.
#
# Reads the client credential bundle when present (default:
# ~/Library/Application Support/NuLaunchpad/llm/client.env) and never prints
# key values. Secrets are written to a umask-077 curl config so they stay out
# of process arguments and shell history.
#
# Usage: scripts/llm-check.sh [--local|--public] [--no-chat] [--help]
#
#   --local    test http://127.0.0.1:4000/v1 and skip Cloudflare Access headers
#   --public   test LLM_BASE_URL with Cloudflare Access headers (the default
#              when LLM_BASE_URL points off-box)
#   --no-chat  stop after readiness and model listing; do not trigger a JIT load
#
# Exit codes: 0 all required checks passed, 1 a check failed, 2 setup problem.
set -euo pipefail
umask 077

LLM_HOME="${LLM_HOME:-$HOME/Library/Application Support/NuLaunchpad/llm}"
CLIENT_ENV="${LLM_CLIENT_ENV:-$LLM_HOME/client.env}"
LOCAL_BASE="http://127.0.0.1:4000/v1"
DEFAULT_BASE="$LOCAL_BASE"
TIMEOUT="${LLM_CHECK_TIMEOUT:-20}"
CHAT_TIMEOUT="${LLM_CHECK_CHAT_TIMEOUT:-300}"
MODE="auto"
RUN_CHAT=1
FAILED=0

usage() {
    sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
    case "$1" in
        --local) MODE="local" ;;
        --public) MODE="public" ;;
        --no-chat) RUN_CHAT=0 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
    shift
done

have() { command -v "$1" >/dev/null 2>&1; }

have curl || { echo "FAIL: curl is required" >&2; exit 2; }
have python3 || { echo "FAIL: python3 is required for JSON parsing" >&2; exit 2; }
PY=python3

if [ -f "$CLIENT_ENV" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$CLIENT_ENV"
    set +a
fi

if [ "$MODE" = "public" ] && [ -z "${LLM_BASE_URL:-}" ]; then
    echo "FAIL: --public needs LLM_BASE_URL (or a client.env that sets it)" >&2
    exit 2
fi

BASE="${LLM_BASE_URL:-$DEFAULT_BASE}"
if [ "$MODE" = "local" ]; then
    BASE="$LOCAL_BASE"
fi
BASE="${BASE%/}"

case "$BASE" in
    */v1) ROOT="${BASE%/v1}" ;;
    *) ROOT="$BASE" ;;
esac

case "$BASE" in
    *127.0.0.1*|*localhost*|*\[::1\]*) LOOPBACK=1 ;;
    *) LOOPBACK=0 ;;
esac

KEY="${LLM_API_KEY:-}"
MODEL="${LLM_MODEL:-}"
MGMT="${LITELLM_MANAGEMENT_KEY:-}"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/llm-check.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

esc() {
    local value="$1"
    value="${value//\\/\\\\}"
    value="${value//\"/\\\"}"
    printf '%s' "$value"
}

add_header() {
    printf 'header = "%s"\n' "$(esc "$2")" >> "$1"
}

redact() {
    local text="$1"
    if [ -n "$KEY" ]; then text="${text//$KEY/[redacted]}"; fi
    if [ -n "$MGMT" ]; then text="${text//$MGMT/[redacted]}"; fi
    if [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
        text="${text//$CF_ACCESS_CLIENT_SECRET/[redacted]}"
    fi
    printf '%s' "$text"
}

AUTH="$TMP/auth.conf"
: > "$AUTH"
if [ -n "$KEY" ]; then
    add_header "$AUTH" "Authorization: Bearer $KEY"
fi
if [ "$LOOPBACK" -eq 0 ] && [ -n "${CF_ACCESS_CLIENT_ID:-}" ] \
    && [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
    add_header "$AUTH" "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID"
    add_header "$AUTH" "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET"
fi

MGMT_AUTH="$TMP/mgmt.conf"
: > "$MGMT_AUTH"
if [ -n "$MGMT" ]; then
    add_header "$MGMT_AUTH" "Authorization: Bearer $MGMT"
fi
# /model/info goes through the same edge as /v1, so a public base needs the
# Cloudflare Access service token there too.
if [ "$LOOPBACK" -eq 0 ] && [ -n "${CF_ACCESS_CLIENT_ID:-}" ] \
    && [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
    add_header "$MGMT_AUTH" "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID"
    add_header "$MGMT_AUTH" "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET"
fi

# Sets HTTP_CODE and writes the body to $3.
fetch() {
    local method="$1" url="$2" out="$3" cfg="$4" max="$5"
    shift 5
    HTTP_CODE="$(curl -sS --max-time "$max" -X "$method" --config "$cfg" \
        -o "$out" -w '%{http_code}' "$@" "$url" 2>"$TMP/curl.err" || true)"
    case "$HTTP_CODE" in
        [0-9][0-9][0-9]) ;;
        *) HTTP_CODE="000" ;;
    esac
}

snippet() {
    head -c 240 "$1" 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g'
}

check_failed() {
    FAILED=1
    echo "FAIL: $*"
}

echo "== LiteLLM =="
echo "   base: ${BASE}"
if [ "$LOOPBACK" -eq 0 ]; then
    if [ -n "${CF_ACCESS_CLIENT_ID:-}" ] && [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
        echo "   edge: Cloudflare Access service token from client.env"
    else
        echo "   edge: no CF_ACCESS_CLIENT_ID/SECRET; a public endpoint will return 403"
    fi
fi
if [ -z "$KEY" ]; then
    echo "   key:  none in the environment; LiteLLM will reject authenticated calls"
fi

fetch GET "$ROOT/health/readiness" "$TMP/ready.json" "$AUTH" "$TIMEOUT"
if [ "$HTTP_CODE" = "200" ]; then
    echo "PASS readiness (200)"
else
    check_failed "readiness returned $HTTP_CODE: $(redact "$(snippet "$TMP/ready.json")")"
fi

MODELS=()
fetch GET "$BASE/models" "$TMP/models.json" "$AUTH" "$TIMEOUT"
if [ "$HTTP_CODE" = "200" ]; then
    while IFS= read -r model_id; do
        if [ -n "$model_id" ]; then MODELS+=("$model_id"); fi
    done < <("$PY" - "$TMP/models.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
for item in data.get("data", []) if isinstance(data, dict) else []:
    if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
        print(item["id"].strip())
PY
)
    if [ "${#MODELS[@]}" -eq 0 ]; then
        check_failed "/v1/models returned an empty alias list"
    else
        echo "PASS models (${#MODELS[@]}): ${MODELS[*]}"
    fi
else
    check_failed "/v1/models returned $HTTP_CODE: $(redact "$(snippet "$TMP/models.json")")"
fi

if [ -n "$MGMT" ] && [ "$HTTP_CODE" != "000" ]; then
    fetch GET "$ROOT/model/info" "$TMP/info.json" "$MGMT_AUTH" "$TIMEOUT"
    if [ "$HTTP_CODE" = "200" ]; then
        echo "INFO model map:"
        "$PY" - "$TMP/info.json" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1]))
except Exception:
    raise SystemExit(1)
rows = data.get("data", data) if isinstance(data, dict) else data
if isinstance(rows, dict):
    rows = [rows]
for row in rows or []:
    if not isinstance(row, dict):
        continue
    alias = row.get("model_name") or row.get("model_group") or "?"
    params = row.get("litellm_params") or {}
    upstream = row.get("model") or params.get("model") or "?"
    api_base = params.get("api_base") or row.get("api_base") or "-"
    mode = (row.get("model_info") or {}).get("mode") or "-"
    print(f"   {alias} -> {upstream}  api_base={api_base}  mode={mode}")
PY
    else
        echo "INFO model map skipped (management key returned $HTTP_CODE)"
    fi
fi

if [ "$RUN_CHAT" -eq 1 ] && [ "${#MODELS[@]}" -gt 0 ]; then
    CHAT_MODEL="${MODEL:-${MODELS[0]}}"
    "$PY" - "$TMP/chat.json" "$CHAT_MODEL" <<'PY'
import json, sys
json.dump(
    {
        "model": sys.argv[2],
        "messages": [{"role": "user", "content": "Reply with the single word: pong"}],
        "max_tokens": 16,
        "temperature": 0,
    },
    open(sys.argv[1], "w"),
)
PY
    echo "   chat: $CHAT_MODEL (a first request may load the model in LM Studio)"
    fetch POST "$BASE/chat/completions" "$TMP/chat.out" "$AUTH" "$CHAT_TIMEOUT" \
        -H 'Content-Type: application/json' --data-binary @"$TMP/chat.json"
    if [ "$HTTP_CODE" = "200" ]; then
        if "$PY" - "$TMP/chat.out" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
choice = (data.get("choices") or [{}])[0]
message = choice.get("message") or {}
content = " ".join((message.get("content") or "").split())
reasoning = " ".join((message.get("reasoning_content") or "").split())
finish = choice.get("finish_reason") or "?"
if content:
    label, text = "reply", content
elif reasoning:
    label, text = "reasoning only (content empty)", reasoning
else:
    label, text = "empty content", ""
usage = data.get("usage") or {}
print(f"PASS chat ({data.get('model', '?')}, finish={finish}): {label}={text[:120]!r}")
if usage:
    print(f"   usage: {usage.get('prompt_tokens', '?')} prompt + "
          f"{usage.get('completion_tokens', '?')} completion")
PY
        then
            :
        else
            check_failed "chat returned 200 but the body was not an OpenAI completion"
        fi
    else
        check_failed "chat returned $HTTP_CODE: $(redact "$(snippet "$TMP/chat.out")")"
    fi
elif [ "$RUN_CHAT" -eq 0 ]; then
    echo "SKIP chat (--no-chat)"
fi

if have lms; then
    echo "== LM Studio =="
    if ps_json="$(lms ps --json 2>/dev/null)"; then
        printf '%s' "$ps_json" | "$PY" -c '
import json, sys
data = json.load(sys.stdin)
items = data.get("models") if isinstance(data, dict) else data
if not isinstance(items, list):
    raise SystemExit(1)
names = [i.get("identifier") or i.get("modelKey") or i.get("path")
         for i in items if isinstance(i, dict)]
names = [n for n in names if n]
suffix = ""
if names:
    suffix = " (" + ", ".join(names) + ")"
print("   loaded: " + str(len(names)) + suffix)
' || echo "   loaded: unreadable"
    else
        echo "   loaded: lms ps failed"
    fi
    if ls_json="$(lms ls --json 2>/dev/null)"; then
        printf '%s' "$ls_json" | "$PY" -c '
import json, sys
data = json.load(sys.stdin)
items = data.get("models") if isinstance(data, dict) else data
if not isinstance(items, list):
    raise SystemExit(1)
print(f"   on disk: {len(items)}")
' || echo "   on disk: unreadable"
    else
        echo "   on disk: lms ls failed"
    fi
else
    echo "== LM Studio =="
    echo "   skipped (lms not on PATH)"
fi

if [ "$FAILED" -ne 0 ]; then
    echo "RESULT: failed"
    exit 1
fi
echo "RESULT: ok"
