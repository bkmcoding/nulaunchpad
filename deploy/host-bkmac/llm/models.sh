#!/bin/bash
#
# models.sh — shell adapter over models.json (the single source of truth),
# sourced by run-lmstudio.sh and switch-model.sh. Not meant to be executed.
#
#   model_spec <key>   sets MODEL, CONTEXT, PARALLEL, GPU, ROUTE and NAME for a key
#   key_for <name>     maps an alias on the command line to a key, or fails
#   all_models         lists every configured model id (for unloading others)
#   selected_key       the key recorded for the next boot, or DEFAULT_KEY
#   select_key <key>   records a choice in RESIDENT_FILE

_LLM_HOME="${LLM_HOME:-$HOME/Library/Application Support/NuLaunchpad/llm}"
MODELS_FILE="${MODELS_FILE:-$_LLM_HOME/models.json}"
RESIDENT_FILE="$_LLM_HOME/resident-model"

DEFAULT_KEY=$(/usr/bin/python3 - "$MODELS_FILE" <<'PY'
import json, sys
print(json.load(open(sys.argv[1]))["default_key"])
PY
)

model_spec() {
  local line
  line=$(/usr/bin/python3 - "$MODELS_FILE" "$1" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
spec = data["models"].get(sys.argv[2])
if not spec:
    sys.exit(1)
for k in ("id", "context", "parallel", "gpu", "route", "name"):
    print(spec.get(k, ""))
PY
  ) || return 1
  local lines=()
  while IFS= read -r entry; do
    lines+=("$entry")
  done <<< "$line"
  MODEL="${lines[0]}"
  CONTEXT="${lines[1]}"
  PARALLEL="${lines[2]}"
  GPU="${lines[3]}"
  ROUTE="${lines[4]}"
  NAME="${lines[5]}"
}

key_for() {
  /usr/bin/python3 - "$MODELS_FILE" "$1" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
alias = sys.argv[2]
for key, spec in data["models"].items():
    if alias == key or alias in spec.get("aliases", []):
        print(key)
        sys.exit(0)
sys.exit(1)
PY
}

all_models() {
  /usr/bin/python3 - "$MODELS_FILE" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
for spec in data["models"].values():
    print(spec["id"])
PY
}

selected_key() {
  local key=""
  if [ -r "$RESIDENT_FILE" ]; then
    key=$(tr -d '[:space:]' <"$RESIDENT_FILE" 2>/dev/null)
  fi
  if model_spec "$key" >/dev/null 2>&1; then
    printf '%s\n' "$key"
  else
    printf '%s\n' "$DEFAULT_KEY"
  fi
}

select_key() {
  local key=$1 tmp
  tmp="$RESIDENT_FILE.$$"
  mkdir -p "$(dirname "$RESIDENT_FILE")" || return 1
  printf '%s\n' "$key" >"$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$RESIDENT_FILE"
}
