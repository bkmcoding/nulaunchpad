#!/bin/bash
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=models.sh
. "$HERE/models.sh"

LMS="$HOME/.lmstudio/bin/lms"
URL="http://127.0.0.1:1234/v1/models"

ready() {
  /usr/bin/curl -fsS --max-time 2 "$URL" >/dev/null 2>&1
}

loaded() {
  "$LMS" ps 2>/dev/null | awk '$1 != "IDENTIFIER" && NF { print $1 }' | grep -qx "$1"
}

preload() {
  # Context and slots belong to one load, not to the model, so a request that
  # JIT-loads this model gets LM Studio's 8K default over four slots. Loading it
  # here, without --ttl, keeps it up at the window the panel and its keys expect.
  #
  # The model is whichever switch-model.sh recorded last, so a switch (e.g. to
  # qwen3.6 or 27b) survives a reboot; Qwen4 SMX4_L is the fallback default.
  local key
  key=$(selected_key)
  model_spec "$key" || return 0
  loaded "$MODEL" && return 0
  local gpu_args=()
  [ -n "${GPU:-}" ] && gpu_args=(--gpu "$GPU")
  "$LMS" load "$MODEL" --context-length "$CONTEXT" --parallel "$PARALLEL" "${gpu_args[@]}" -y >/dev/null 2>&1 || true
}

stop() {
  "$LMS" server stop >/dev/null 2>&1 || true
}
trap stop EXIT TERM INT

/usr/bin/open -a "LM Studio" >/dev/null 2>&1 || true

for _ in $(seq 1 3); do
  ready && break
  "$LMS" server start --port 1234 --bind 127.0.0.1 >/dev/null 2>&1 || true
  sleep 4
done

ready || exit 1

preload

while ready; do
  sleep 10
done
