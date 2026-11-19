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
#   --public   test LLM_BASE_URL and send Cloudflare Access headers when set
#              (auto mode sends them when LLM_BASE_URL is not loopback)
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
    local line
    while IFS= read -r line; do
        case "$line" in
            '#!'*) continue ;;
            '#'*)
                line="${line#\#}"
                printf '%s\n' "${line# }"
                ;;
            *) break ;;
        esac
    done < "${BASH_SOURCE[0]}"
}

require_positive_int() {
    case "$2" in
        ''|*[!0-9]*) ;;
        *) if [ "$2" -gt 0 ]; then return 0; fi ;;
    esac
    echo "FAIL: $1 must be a positive integer" >&2
    exit 2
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

require_positive_int LLM_CHECK_TIMEOUT "$TIMEOUT"
require_positive_int LLM_CHECK_CHAT_TIMEOUT "$CHAT_TIMEOUT"

if [ -f "$CLIENT_ENV" ] && [ ! -r "$CLIENT_ENV" ]; then
    echo "FAIL: $CLIENT_ENV is not readable" >&2
    exit 2
fi

if [ -f "$CLIENT_ENV" ]; then
    ENV_MODE="$("$PY" - "$CLIENT_ENV" <<'PY'
import os, sys
mode = os.stat(sys.argv[1]).st_mode & 0o777
print(f"{mode:03o}")
raise SystemExit(0 if mode & 0o077 == 0 else 1)
PY
)" || {
        echo "FAIL: $CLIENT_ENV is mode ${ENV_MODE:-unknown}; run: chmod 600 \"$CLIENT_ENV\"" >&2
        exit 2
    }
    set -a
    # shellcheck disable=SC1090
    if ! . "$CLIENT_ENV"; then
        set +a
        echo "FAIL: could not source $CLIENT_ENV" >&2
        exit 2
    fi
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

LOOPBACK="$("$PY" - "$BASE" <<'PY'
import sys
from urllib.parse import urlparse

host = (urlparse(sys.argv[1]).hostname or "").lower().rstrip(".")
print("1" if host in {"localhost", "127.0.0.1", "::1"} or host.startswith("127.") else "0")
PY
)" || LOOPBACK=0

case "$MODE" in
    local) USE_EDGE=0 ;;
    public) USE_EDGE=1 ;;
    *) USE_EDGE=$((1 - LOOPBACK)) ;;
esac

KEY="${LLM_API_KEY:-}"
MODEL="${LLM_MODEL:-}"
MGMT="${LITELLM_MANAGEMENT_KEY:-}"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/llm-check.XXXXXX")" || {
    echo "FAIL: cannot create a temporary directory" >&2
    exit 2
}
trap 'rm -rf "$TMP"' EXIT

esc() {
    local value="$1"
    value="${value//\\/\\\\}"
    value="${value//\"/\\\"}"
    printf '%s' "$value"
}

display_url() {
    local url="$1"
    case "$url" in
        *://*@*) printf '%s://[redacted]@%s' "${url%%://*}" "${url##*@}" ;;
        *) printf '%s' "$url" ;;
    esac
}

add_header() {
    local file="$1" value="$2"
    case "$value" in
        *$'\n'*|*$'\r'*)
            echo "FAIL: a credential contains a line break; refusing to write the curl config" >&2
            exit 2
            ;;
    esac
    printf 'header = "%s"\n' "$(esc "$value")" >> "$file"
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
if [ "$USE_EDGE" -eq 1 ] && [ -n "${CF_ACCESS_CLIENT_ID:-}" ] \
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
if [ "$USE_EDGE" -eq 1 ] && [ -n "${CF_ACCESS_CLIENT_ID:-}" ] \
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

failure_detail() {
    local out="$1"
    if [ "$HTTP_CODE" = "000" ] && [ -s "$TMP/curl.err" ]; then
        redact "$(snippet "$TMP/curl.err")"
    else
        redact "$(snippet "$out")"
    fi
}

check_failed() {
    FAILED=1
    echo "FAIL: $*"
}

echo "== LiteLLM =="
echo "   base: $(display_url "$BASE")"
if [ "$USE_EDGE" -eq 1 ]; then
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
    check_failed "readiness returned $HTTP_CODE: $(failure_detail "$TMP/ready.json")"
fi

MODELS=()
fetch GET "$BASE/models" "$TMP/models.json" "$AUTH" "$TIMEOUT"
if [ "$HTTP_CODE" = "200" ]; then
    if model_ids="$("$PY" - "$TMP/models.json" <<'PY'
import json, sys

try:
    data = json.load(open(sys.argv[1]))
except Exception:
    raise SystemExit(1)

items = data.get("data", []) if isinstance(data, dict) else []
if not isinstance(items, list):
    raise SystemExit(1)

for item in items:
    if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
        print(item["id"].strip())
PY
    )"; then
        while IFS= read -r model_id; do
            if [ -n "$model_id" ]; then MODELS+=("$model_id"); fi
        done <<< "$model_ids"
        if [ "${#MODELS[@]}" -eq 0 ]; then
            check_failed "/v1/models returned an empty alias list"
        else
            echo "PASS models (${#MODELS[@]}): ${MODELS[*]}"
        fi
    else
        check_failed "/v1/models returned 200 but was not a valid OpenAI model list"
    fi
else
    check_failed "/v1/models returned $HTTP_CODE: $(failure_detail "$TMP/models.json")"
fi

if [ -n "$MGMT" ]; then
    fetch GET "$ROOT/model/info" "$TMP/info.json" "$MGMT_AUTH" "$TIMEOUT"
    if [ "$HTTP_CODE" = "200" ]; then
        echo "INFO model map:"
        if ! "$PY" - "$TMP/info.json" <<'PY'
import json, sys

try:
    data = json.load(open(sys.argv[1]))
except Exception:
    raise SystemExit(1)

rows = data.get("data", data) if isinstance(data, dict) else data
if isinstance(rows, dict):
    rows = [rows]
if not isinstance(rows, list):
    raise SystemExit(1)


def safe_url(value):
    text = str(value or "-")
    scheme, sep, rest = text.partition("://")
    if not sep:
        return text
    authority, slash, path = rest.partition("/")
    if "@" in authority:
        host = authority.rsplit("@", 1)[1]
        return f"{scheme}://[redacted]@{host}{slash}{path}"
    return text


shown = False
for row in rows:
    if not isinstance(row, dict):
        continue
    alias = row.get("model_name") or row.get("model_group") or "?"
    params = row.get("litellm_params") or {}
    if not isinstance(params, dict):
        params = {}
    info = row.get("model_info") or {}
    upstream = row.get("model") or params.get("model") or "?"
    api_base = params.get("api_base") or row.get("api_base") or "-"
    mode = (info.get("mode") if isinstance(info, dict) else None) or "-"
    print(f"   {alias} -> {upstream}  api_base={safe_url(api_base)}  mode={mode}")
    shown = True

if not shown:
    print("   (empty map)")
PY
        then
            echo "   (unreadable model map)"
        fi
    else
        echo "INFO model map skipped (management key returned $HTTP_CODE)"
    fi
fi

if [ "$RUN_CHAT" -eq 1 ] && [ "${#MODELS[@]}" -gt 0 ]; then
    CHAT_MODEL="${MODEL:-${MODELS[0]}}"
    if ! "$PY" - "$TMP/chat.json" "$CHAT_MODEL" <<'PY'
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
    then
        echo "FAIL: could not build the chat request" >&2
        exit 2
    fi
    echo "   chat: $CHAT_MODEL (a first request may load the model in LM Studio)"
    fetch POST "$BASE/chat/completions" "$TMP/chat.out" "$AUTH" "$CHAT_TIMEOUT" \
        -H 'Content-Type: application/json' --data-binary @"$TMP/chat.json"
    if [ "$HTTP_CODE" = "200" ]; then
        if "$PY" - "$TMP/chat.out" <<'PY'
import json, sys

try:
    data = json.load(open(sys.argv[1]))
except Exception:
    raise SystemExit(1)

if not isinstance(data, dict):
    raise SystemExit(1)
choices = data.get("choices")
if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
    raise SystemExit(1)
choice = choices[0]
message = choice.get("message") or {}
if not isinstance(message, dict):
    message = {}
content = " ".join((message.get("content") or "").split())
reasoning = " ".join((message.get("reasoning_content") or "").split())
finish = choice.get("finish_reason") or "?"
if content:
    label, text = "reply", content
elif reasoning:
    label, text = "reasoning only (content empty)", reasoning
else:
    raise SystemExit(1)
usage = data.get("usage") or {}
if not isinstance(usage, dict):
    usage = {}
print(f"PASS chat ({data.get('model', '?')}, finish={finish}): {label}={text[:120]!r}")
if usage:
    print(f"   usage: {usage.get('prompt_tokens', '?')} prompt + "
          f"{usage.get('completion_tokens', '?')} completion")
PY
        then
            :
        else
            check_failed "chat returned 200 but no assistant content or an invalid OpenAI completion body"
        fi
    else
        check_failed "chat returned $HTTP_CODE: $(failure_detail "$TMP/chat.out")"
    fi
elif [ "$RUN_CHAT" -eq 0 ]; then
    echo "SKIP chat (--no-chat)"
else
    echo "SKIP chat (no models listed)"
fi

if have lms; then
    echo "== LM Studio =="
    if ps_json="$(lms ps --json 2>/dev/null)"; then
        printf '%s' "$ps_json" | "$PY" -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception:
    raise SystemExit(1)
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
try:
    data = json.load(sys.stdin)
except Exception:
    raise SystemExit(1)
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
