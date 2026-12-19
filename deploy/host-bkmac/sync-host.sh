#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
LIVE_ROOT="${NU_LAUNCHPAD_HOME:-$HOME/Library/Application Support/NuLaunchpad}"

FILES=(
  "llm/models.json"
  "llm/models.sh"
  "llm/run-lmstudio.sh"
  "llm/switch-model.sh"
  "llm/litellm.yaml"
  "comfyui-gateway/memory-broker.py"
  "comfyui-gateway/run-comfyui.sh"
  "comfyui-gateway/check-health.sh"
  "comfyui-gateway/tests/test_memory_broker.py"
  "comfyui-gateway/tests/test_llm_stack.sh"
)

mode="${1:---check}"

secret_check() {
  local hits=0
  for rel in "${FILES[@]}"; do
    local target="$HERE/$rel"
    [ -f "$target" ] || continue
    if grep -En '(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY)' "$target" >/dev/null 2>&1; then
      printf 'FAIL  possible secret pattern in %s\n' "$rel" >&2
      hits=1
    fi
  done
  return "$hits"
}

case "$mode" in
  --pull)
    for rel in "${FILES[@]}"; do
      src="$LIVE_ROOT/$rel"
      dst="$HERE/$rel"
      [ -f "$src" ] || { printf 'FAIL  missing live file: %s\n' "$src" >&2; exit 1; }
      mkdir -p "$(dirname "$dst")"
      cp -p "$src" "$dst"
    done
    secret_check
    printf 'PASS  pulled %d allow-listed host file(s) (secret scan clean)\n' "${#FILES[@]}"
    ;;
  --check)
    drift=0
    for rel in "${FILES[@]}"; do
      src="$LIVE_ROOT/$rel"
      dst="$HERE/$rel"
      if [ ! -f "$dst" ]; then
        printf 'DRIFT missing in repo: %s\n' "$rel" >&2
        drift=1
      elif [ ! -f "$src" ]; then
        printf 'DRIFT missing on host: %s\n' "$rel" >&2
        drift=1
      elif ! diff -u "$dst" "$src"; then
        drift=1
      fi
    done
    [ "$drift" -eq 0 ] && printf 'PASS  all %d host file(s) match repo mirror\n' "${#FILES[@]}"
    exit "$drift"
    ;;
  *)
    printf 'usage: %s [--pull|--check]\n' "$0" >&2
    exit 2
    ;;
esac
