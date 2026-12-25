#!/bin/bash
#
# switch-model.sh — make one configured model the resident one, and record
# the choice so run-lmstudio.sh preloads it again after a reboot.
#
#   ./switch-model.sh status      # what is loaded, with context and slots
#   ./switch-model.sh qwen3.6     # Qwen 3.6 35B-A3B at 65536 tokens, 1 slot
#   ./switch-model.sh qwen4       # Qwen4 35B-A3B at 65536 tokens, 1 slot
#   ./switch-model.sh 27b         # Qwen 3.8 27B at 32768 tokens, 1 slot
#   ./switch-model.sh qwen3.5-9b  # Qwen 3.5 9B at 32768 tokens, 1 slot
#   ./switch-model.sh gemma4      # Gemma 4 E4B at 32768 tokens, 1 slot
#
# Large models do not fit together alongside OrbStack on a 64 GB Mac, so
# switching unloads any other resident LLM first. Context and slots belong to
# a load, not to a model, which is why they come from models.sh rather than
# from LM Studio's 8K/four-slot default.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=models.sh
. "$HERE/models.sh"

LMS="$HOME/.lmstudio/bin/lms"
API="http://127.0.0.1:1234/api/v0/models"

usage() {
  cat >&2 <<'USAGE'
usage: switch-model.sh [status|qwen3.6|qwen4|27b|qwen3.5-9b|gemma4]

  status      list resident models with their context length and slot count
  qwen3.6     qwen3.6-35b-a3b-abliterated-v4 at 65536 tokens over 1 slot
  qwen4       qwen4-35b-a3b-obliterated-i1   at 65536 tokens over 1 slot (--gpu max)
  27b         qwen/qwen3.8-27b               at 32768 tokens over 1 slot
  qwen3.5-9b  qwen3.5-9b                     at 32768 tokens over 1 slot
  gemma4      google/gemma-4-e4b             at 32768 tokens over 1 slot

Aliases qwen36, local-qwen36-35b, local-llm, local-qwen4-35b,
local-qwen35-9b, and local-gemma-4b are accepted. The choice is recorded,
so the next boot preloads the same model.
USAGE
}

pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*" >&2; exit 1; }

[ -x "$LMS" ] || fail "lms not found at $LMS"

# Columns: IDENTIFIER MODEL STATUS SIZE CONTEXT PARALLEL …, where SIZE is a
# number and a unit ("30.90 GB"), so context and slots are fields 6 and 7.
resident() {
  "$LMS" ps 2>/dev/null | awk '$1 != "IDENTIFIER" && NF { print $1, $6, $7 }'
}

show_status() {
  local rows
  rows=$(resident)
  if [ -z "$rows" ]; then
    printf 'no model is loaded\n'
    printf 'next boot preloads: %s\n' "$(selected_key)"
    return 0
  fi
  printf '%-26s %10s %6s\n' MODEL CONTEXT SLOTS
  printf '%s\n' "$rows" | while read -r id context slots; do
    printf '%-26s %10s %6s\n' "$id" "$context" "$slots"
  done
  printf 'next boot preloads: %s\n' "$(selected_key)"
}

server_ready() {
  /usr/bin/curl -fsS --max-time 3 "$API" >/dev/null 2>&1
}

# loaded_row <model id> — prints "<context> <slots>" when it is resident.
loaded_row() {
  resident | awk -v m="$1" '$1 == m { print $2, $3 }'
}

case "${1:-status}" in
  status|"") show_status; exit 0 ;;
  -h|--help|help) usage; exit 0 ;;
esac

KEY=$(key_for "$1") || { usage; exit 2; }
model_spec "$KEY"

server_ready \
  || fail "LM Studio is not answering on 127.0.0.1:1234 — start it with: launchctl kickstart -k gui/$(id -u)/com.nulaunchpad.llm-lmstudio"

# Already resident at the right shape: leave the instance alone. Reloading costs
# tens of seconds and would drop any conversation the model is holding. The
# choice is still recorded, so the next boot comes back to this model.
row=$(loaded_row "$MODEL")
if [ "$row" = "$CONTEXT $PARALLEL" ]; then
  select_key "$KEY" && pass "$NAME already resident at $CONTEXT tokens, $PARALLEL slots"
  exit 0
fi

if [ -n "$row" ]; then
  printf 'reloading %s (%s) at %s tokens, %s slots\n' "$MODEL" "$row" "$CONTEXT" "$PARALLEL" >&2
else
  printf 'loading %s at %s tokens, %s slots\n' "$MODEL" "$CONTEXT" "$PARALLEL" >&2
fi

for OTHER in $(all_models); do
  [ "$OTHER" = "$MODEL" ] && continue
  if [ -n "$(loaded_row "$OTHER")" ]; then
    "$LMS" unload "$OTHER" >/dev/null 2>&1 \
      && pass "unloaded $OTHER" \
      || fail "could not unload $OTHER"
  fi
done

[ -n "$row" ] && "$LMS" unload "$MODEL" >/dev/null 2>&1

log=$(mktemp "${TMPDIR:-/tmp}/switch-model.XXXXXX")
trap 'rm -f "$log"' EXIT
gpu_args=()
[ -n "${GPU:-}" ] && gpu_args=(--gpu "$GPU")
if ! "$LMS" load "$MODEL" --context-length "$CONTEXT" --parallel "$PARALLEL" "${gpu_args[@]}" -y >"$log" 2>&1; then
  printf 'load output:\n' >&2
  tr '\r' '\n' <"$log" | tail -5 >&2
  fail "could not load $MODEL"
fi

loaded=$(loaded_row "$MODEL")
if [ "$loaded" != "$CONTEXT $PARALLEL" ]; then
  show_status >&2
  fail "$MODEL came up as '${loaded:-not loaded}', expected '$CONTEXT $PARALLEL'"
fi

select_key "$KEY" || fail "loaded $MODEL but could not record the choice in $RESIDENT_FILE"

pass "$NAME resident at $CONTEXT tokens, $PARALLEL slots"
printf '\n%s\n' "route: $ROUTE"
printf '%s\n' "next boot preloads the same model"
