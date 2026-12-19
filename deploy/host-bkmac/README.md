# `bkmac` Host Runtime Mirror

Versioned mirror of the live non-secret orchestration files under
`~/Library/Application Support/NuLaunchpad/`. Generic deployment templates
under `deploy/gateway/` are left untouched.

## Included Files (Explicit Allow-List)
- `llm/models.json` — single source of truth for model IDs, contexts, slots, `--gpu`, RAM estimates, LiteLLM route names, and aliases.
- `llm/models.sh`, `llm/run-lmstudio.sh`, `llm/switch-model.sh`
- `llm/litellm.yaml` *(references `os.environ/...` only — zero inline secrets)*
- `comfyui-gateway/memory-broker.py`, `comfyui-gateway/run-comfyui.sh`, `comfyui-gateway/check-health.sh`
- `comfyui-gateway/tests/test_memory_broker.py`, `comfyui-gateway/tests/test_llm_stack.sh`

## Explicitly Excluded
`*.env`, `control.key`, `*.sqlite*`, `keys-*.sql`, `backups/`, `health-alerts/`,
`venv/`, `resident-model`, `*.bak-*`.

## Usage
```bash
# Copy latest live host files into this directory (runs a secret-pattern check):
./sync-host.sh --pull

# Check for drift between live host files and this repo mirror:
./sync-host.sh --check
```

To roll back a live file after reviewing `git diff`, copy it back from here to
`~/Library/Application Support/NuLaunchpad/<path>` and kickstart the affected
`com.nulaunchpad.*` LaunchAgent.
