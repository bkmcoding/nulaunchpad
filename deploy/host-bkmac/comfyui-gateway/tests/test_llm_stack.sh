#!/usr/bin/env bash
set -euo pipefail

LLM_HOME="$HOME/Library/Application Support/NuLaunchpad/llm"
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*" >&2; exit 1; }

# 1. Verify models.sh aliases & specs
bash -c "
set -euo pipefail
source '$LLM_HOME/models.sh'
test \"\$(key_for qwen3.6)\" = 'qwen3.6'
test \"\$(key_for qwen36)\" = 'qwen3.6'
test \"\$(key_for local-llm)\" = 'qwen4'
test \"\$(key_for local-qwen36-35b)\" = 'qwen3.6'
test \"\$(key_for qwen4)\" = 'qwen4'
test \"\$(key_for qwen4-obliterated)\" = 'qwen4'
test \"\$(key_for qwen4-35b-a3b-obliterated-i1)\" = 'qwen4'
test \"\$(key_for 27b)\" = '27b'
test \"\$(key_for gemma4)\" = 'gemma4'
test \"\$(key_for qwen3.5-9b)\" = 'qwen3.5-9b'
test \"\$(key_for qwen35-9b)\" = 'qwen3.5-9b'
test \"\$(key_for local-qwen35-9b)\" = 'qwen3.5-9b'
model_spec qwen3.6
test \"\$PARALLEL\" = '1'
test \"\$CONTEXT\" = '65536'
model_spec qwen4
test \"\$PARALLEL\" = '1'
test \"\$CONTEXT\" = '65536'
test \"\$GPU\" = 'max'
test \"\$ROUTE\" = 'local-qwen4-35b'
model_spec 27b
test \"\$ROUTE\" = 'qwen3.8-27b'
model_spec qwen3.5-9b
test \"\$PARALLEL\" = '1'
test \"\$CONTEXT\" = '32768'
"
pass "models.sh aliases and specs"

# 1b. Verify litellm.yaml matches models.json (drift check)
python3 - "$LLM_HOME" <<'PY'
import json, pathlib, re, sys
llm = pathlib.Path(sys.argv[1])
catalog = json.loads((llm / "models.json").read_text())
yaml_text = (llm / "litellm.yaml").read_text()

# Minimal parser for model_list entries (name -> litellm_params.model)
routes = {}
cur_name = None
for line in yaml_text.splitlines():
    m = re.match(r"^\s*-\s*model_name:\s*(\S+)\s*$", line)
    if m:
        cur_name = m.group(1)
        continue
    m2 = re.match(r"^\s*model:\s*(\S+)\s*$", line)
    if m2 and cur_name:
        routes[cur_name] = m2.group(1)
        cur_name = None

default_key = catalog["default_key"]
default_id = catalog["models"][default_key]["id"]
assert routes.get("local-llm") == f"openai/{default_id}", f"local-llm drifted: {routes.get('local-llm')} != openai/{default_id}"
for key, spec in catalog["models"].items():
    expected = f"openai/{spec['id']}"
    assert routes.get(spec["id"]) == expected, f"{spec['id']} missing/drifted in litellm.yaml: {routes.get(spec['id'])}"
    assert routes.get(spec["route"]) == expected, f"route {spec['route']} missing/drifted in litellm.yaml: {routes.get(spec['route'])}"
PY
pass "models.json matches litellm.yaml (no drift)"

# 2. Verify switch-model.sh status & help
bash "$LLM_HOME/switch-model.sh" --help >/dev/null 2>&1 || fail "switch-model.sh --help"
status_out="$(bash "$LLM_HOME/switch-model.sh" status)"
printf '%s\n' "$status_out" | grep -q 'next boot preloads:' || fail "switch-model.sh status missing preload line"
pass "switch-model.sh status and help"

# 3. Verify Caddy :18082 auth, 404, and request_body limits
set -a
# shellcheck source=/dev/null
. "$HOME/Library/Application Support/NuLaunchpad/gateway/gateway.env"
set +a

code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: comfy-bot-key.bkmcoding.com" http://127.0.0.1:18082/system_stats)
[ "$code" = "401" ] || fail "unauth comfy-bot-key expected 401, got $code"
pass "Caddy :18082 rejects unauthenticated keyed request (401)"

code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: comfy-bot-key.bkmcoding.com" -H "Authorization: Bearer $BOT_COMFY_KEY" http://127.0.0.1:18082/not-allowed)
[ "$code" = "404" ] || fail "unknown path expected 404, got $code"
pass "Caddy :18082 blocks unknown path (404)"

tmp_big=$(mktemp)
trap 'rm -f "$tmp_big"' EXIT
dd if=/dev/zero bs=1024 count=2200 2>/dev/null | tr '\0' 'a' > "$tmp_big"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Host: comfy-bot-key.bkmcoding.com" -H "Authorization: Bearer $BOT_COMFY_KEY" --data-binary @"$tmp_big" http://127.0.0.1:18082/prompt)
[ "$code" = "413" ] || fail "oversized /prompt (>2MB) expected 413, got $code"
pass "Caddy :18082 enforces 2MB body cap on /prompt (413)"

dd if=/dev/zero bs=1024 count=8 2>/dev/null | tr '\0' 'a' > "$tmp_big"
code=$(curl -s -o /dev/null -w '%{http_code}' -X GET -H "Host: comfy-bot-key.bkmcoding.com" -H "Authorization: Bearer $BOT_COMFY_KEY" --data-binary @"$tmp_big" http://127.0.0.1:18082/queue)
[ "$code" = "413" ] || fail "oversized GET /queue (>4KB) expected 413, got $code"
pass "Caddy :18082 enforces 4KB body cap on GET /queue (413)"

# 4. Run nulaunchpad llm-check.sh (--local --no-chat) and verify public edge /models
NULAUNCHPAD_REPO="${NULAUNCHPAD_REPO:-$HOME/documents/github/nulaunchpad}"
bash "$NULAUNCHPAD_REPO/scripts/llm-check.sh" --local --no-chat
python3 - <<'PY'
import json, pathlib, urllib.request
env = {}
for line in (pathlib.Path.home() / "documents/github/tibblesbotbig/.env").read_text().splitlines():
    if "=" in line and not line.lstrip().startswith("#"):
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip("'\"")
key = env.get("LMSTUDIO_API_KEY") or env.get("BLLM_API_KEY")
if not key:
    raise SystemExit("FAIL: LMSTUDIO_API_KEY/BLLM_API_KEY missing in tibblesbotbig/.env")
headers = {"Authorization": f"Bearer {key}", "User-Agent": "curl/8.7.1"}
for path in ("/v1/models", "/api/v0/models"):
    req = urllib.request.Request(f"https://llm-api.bkmcoding.com{path}", headers=headers)
    with urllib.request.urlopen(req, timeout=10) as r:
        assert r.status == 200, f"{path} returned {r.status}"
        body = json.loads(r.read())
        if path == "/api/v0/models":
            loaded = [m["id"] for m in body.get("data", []) if m.get("state") == "loaded"]
            print(f"PASS  edge {path} — HTTP 200, loaded: {', '.join(loaded) or 'none'}")
        else:
            print(f"PASS  edge {path} — HTTP 200")
PY
pass "all Phase 1 smoke checks passed"
