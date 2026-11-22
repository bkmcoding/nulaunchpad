# Using the local LLM: LiteLLM and LM Studio

How the `llm.bkmcoding.com` stack is wired, how to call it with its keys, how
to see and change which models are reachable, and how to test it.

## Deployment shape

The reference deployment is **cloudflared straight to LiteLLM**. The Caddy
gateway, whisper.cpp, TTS and ComfyUI templates under `deploy/gateway/` are not
in this path.

```text
client
  |  HTTPS + Cloudflare Access (service token or browser login)
  v
llm.bkmcoding.com  (Cloudflare edge)
  |  outbound tunnel
  v
cloudflared -> http://127.0.0.1:4000        LiteLLM (venv, PostgreSQL)
  |  openai/<model-id>
  v
http://127.0.0.1:1234/v1                    LM Studio server
```

Consequences worth knowing:

- LiteLLM virtual keys reach LiteLLM unchanged, so their model allowlists,
  budgets and expiry apply to public clients. (The Caddy template overwrote
  `Authorization` with the master key, which would have bypassed all of that.)
- Model loading is owned by LM Studio, not LiteLLM. LiteLLM only routes to a
  model id; LM Studio loads it on demand.
- `llm.bkmcoding.com` returns `403` without Access credentials. That is the
  edge policy, not a LiteLLM error.

## Credentials

The client bundle lives in `~/Library/Application Support/NuLaunchpad/llm/client.env`
(mode `0600`, never committed):

| Variable | Purpose |
| --- | --- |
| `LLM_BASE_URL` | Public base URL ending in `/v1`, normally `https://llm.bkmcoding.com/v1` |
| `LLM_API_KEY` | LiteLLM virtual key (`sk-...`) |
| `LLM_MODEL` | Alias to use for chat, normally `local-llm` |
| `LITELLM_MANAGEMENT_KEY` | Optional Management key used by the smoke test for `/model/info`; keep it out of shared client bundles |
| `CF_ACCESS_CLIENT_ID` | Cloudflare Access service token client ID |
| `CF_ACCESS_CLIENT_SECRET` | Cloudflare Access service token secret |

The smoke test refuses a bundle that group or other users can read (exit `2`),
so keep it mode `0600`.

Server-side values in `litellm.env` stay on the Mac: `LITELLM_MASTER_KEY`,
`DATABASE_URL`, `DIRECT_URL`, `LLM_API_KEY` (the placeholder sent to LM Studio).

Create or revoke client keys in the LiteLLM UI at `http://127.0.0.1:4000/ui`
(**Virtual Keys**), or from NuLaunchpad's root-admin LiteLLM service page
(**Access keys**), which calls `/key/generate` and `/key/delete`
with the management key stored in the extension settings.

## Call it

```bash
set -a; . "$HOME/Library/Application Support/NuLaunchpad/llm/client.env"; set +a

curl -sS "$LLM_BASE_URL/chat/completions" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -H 'Content-Type: application/json' \
  -d "{\"model\":\"$LLM_MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"ping\"}],\"max_tokens\":32}"
```

Loopback, no Access headers and no tunnel:

```bash
curl -sS http://127.0.0.1:4000/v1/models \
  -H "Authorization: Bearer $LLM_API_KEY"
```

OpenAI SDK:

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url=os.environ["LLM_BASE_URL"],
    api_key=os.environ["LLM_API_KEY"],
    default_headers={
        "CF-Access-Client-Id": os.environ["CF_ACCESS_CLIENT_ID"],
        "CF-Access-Client-Secret": os.environ["CF_ACCESS_CLIENT_SECRET"],
    },
)
print(client.chat.completions.create(
    model=os.environ["LLM_MODEL"],
    messages=[{"role": "user", "content": "ping"}],
    max_tokens=32,
).choices[0].message.content)
```

In scripts, do not pass keys as command arguments: the expanded header is
visible in the local process list. The checked-in smoke test writes them to a
mode-0600 curl config instead. The interactive one-liners above do expand the
header into curl's argv, so use them only on a trusted host.

## Which models are reachable

The deployed config is
`~/Library/Application Support/NuLaunchpad/llm/litellm.yaml`:

```yaml
model_list:
  - model_name: local-llm
    litellm_params:
      model: openai/qwen/qwen3.8-27b
      api_base: http://127.0.0.1:1234/v1
      api_key: os.environ/LLM_API_KEY
```

`model_name` is what clients send. `litellm_params.model` is the id forwarded
to LM Studio, and it must match an id from `lms ls --json` exactly.

List what clients can call:

```bash
curl -sS http://127.0.0.1:4000/v1/models \
  -H "Authorization: Bearer $LLM_API_KEY"
```

Map aliases to upstreams (needs the master or a management key):

```bash
curl -sS http://127.0.0.1:4000/model/info \
  -H "Authorization: Bearer $LITELLM_MASTER_KEY"
```

A Management key is enough; the smoke test uses `LITELLM_MANAGEMENT_KEY` for
this call and redacts credentials embedded in a printed `api_base`.

### Add more models

One entry per model, using the ids LM Studio reports:

```yaml
model_list:
  - model_name: local-llm
    litellm_params:
      model: openai/qwen/qwen3.8-27b
      api_base: http://127.0.0.1:1234/v1
      api_key: os.environ/LLM_API_KEY
  - model_name: gemma-4b
    litellm_params:
      model: openai/google/gemma-4-e4b
      api_base: http://127.0.0.1:1234/v1
      api_key: os.environ/LLM_API_KEY
```

To pass any LM Studio id through without listing each one:

```yaml
  - model_name: "*"
    litellm_params:
      model: "openai/*"
      api_base: http://127.0.0.1:1234/v1
      api_key: os.environ/LLM_API_KEY
```

Wildcards make every LM Studio model callable, including embedding models, and
they widen what a virtual key can reach. Prefer explicit aliases when budgets
or model scoping matter.

Restart LiteLLM after editing the file:

```bash
launchctl kickstart -k "gui/$(id -u)/com.nulaunchpad.llm-litellm"
curl -fsS http://127.0.0.1:4000/health/readiness
```

### Route a downloaded model from the Panel

In **Launchpad services → LiteLLM → Models**, the **Downloaded but not routed**
group has a **Route** action on each row. It opens a confirmation dialog with a
model alias prefilled from the LM Studio model ID. Edit the alias if you want a
shorter client-facing name, then confirm. Nothing is written until you confirm.

NuLaunchpad uses LiteLLM's model-management API with the Management key:

- If the alias does not exist, `POST /model/new` creates it with the upstream
  `openai/<inventory id>`. The new route copies `api_base` from the single
  existing local OpenAI-compatible route so LM Studio stays on its current
  address. Upstream credentials are not copied.
- If the alias already exists with one deployment, `POST /model/update` changes
  only that deployment's upstream model. Its API base, key, and other settings
  stay in place. This repairs an alias that points at an old or removed model.
- If the alias has multiple deployments, or is declared in `config.yaml`, the
  Panel refuses the write and explains where to change it. It does not guess
  which load-balanced deployment to repoint.

This requires database-backed LiteLLM model management
(`STORE_MODEL_IN_DB=True`) and a management key with `/model/info`,
`/model/new`, and `/model/update`. The alias list refreshes after the write, so
routing coverage changes without a page reload.

## LM Studio: loading and unloading

LiteLLM does not load anything. LM Studio decides what occupies memory.

From the Panel, **Launchpad services → LiteLLM → Models** lists the downloaded
models with their load state and a **Load** or **Unload** button per row. The
buttons use LM Studio 0.4's `POST /api/v1/models/load` and
`POST /api/v1/models/unload` endpoints, routed through the signed host agent
when `agent_lmstudio_service_id` is set, so LM Studio can stay bound to
`127.0.0.1`. The agent needs `actions = ["models", "load", "unload"]` on that
entry and advertises `models.control`; an older agent or an older LM Studio
build is reported in the UI instead of failing silently. Through the agent the
load is asynchronous: the Panel gets an operation immediately, polls
`GET /v1/operations/{id}` every two seconds, and refreshes the list when it
finishes, so no proxy request waits for the model.

Clicking **Load** on an agent-managed row first runs LM Studio's own
`lms load --estimate-only` for the drafted context (or LM Studio's default when
the field is blank). If the estimated total fits usable memory after
`agent_model_memory_reserve_mb` (2048 MiB by default, kept free for macOS and
other applications), the load is queued; the Panel passes an explicit bypass of
the older file-size check because the LM Studio estimate is more accurate. If
the estimate exceeds usable memory, the row shows a **Memory check** panel and
nothing is queued until **Load anyway** is clicked. If the host agent cannot
produce an estimate, the file-size check remains the fallback and can return
`insufficient_memory`, which also offers **Load anyway**. The file-size badge
remains a fast preflight: it compares the model file size only and ignores the
KV cache, while the LM Studio estimate includes the drafted context. The
**Load settings** dialog on each unloaded row holds the optional overrides:
`context_length`, capped at the model's reported maximum; flash attention
(LM Studio default, on, or off); `eval_batch_size` and `num_experts`; and KV
cache placement (LM Studio default, GPU, or RAM). Blank fields and default
choices are omitted from the request, so LM Studio applies its own defaults;
set a field only when you want to override it. Each reaches LM Studio through
the agent or directly. Keeping the KV cache on the CPU
(`offload_kv_cache_to_gpu: false`) lowers GPU memory use at the cost of slower
attention, but the file-size badge still compares only the model file size with
usable memory.

When exactly one model is loaded, every other downloaded row also has a
**Swap** action. Swap runs the same LM Studio estimate for the target's drafted
context, then queues one agent operation that unloads the current instance and
loads the target. Because the unload happens first, the target is estimated
against the memory the host would have then: current usable memory plus the
loaded model's file size, capped at total memory minus the configured reserve.
Using the file size accounts for the weights the unload frees without assuming
the old model's KV cache. If the estimate is unavailable or the target is larger
than that headroom, the row shows a **Memory check** panel and requires **Swap
anyway**;
nothing is queued until it is clicked. The swap is one operation ID: the Panel
polls that single operation, and it reports failure if the unload fails or if
the target cannot load after the unload. A failed target load leaves the host with
no model, so the refreshed inventory shows the actual state. Swap needs a host
agent with the `models.swap` capability and a service configured with both the
`load` and `unload` actions; direct mode has no safe atomic swap.

You can also run the same check without loading by using the row's **Estimate**
action. It asks the host agent to run LM Studio's own `lms load --estimate-only`
for the drafted context (or LM Studio's default context when the field is blank)
and returns the estimated GPU and total memory, the context length LM Studio
used, its confidence (often `LOW`), and its own message. The Panel compares the
total with the same usable-memory figure and labels the result **LM Studio
estimate**. The Load flow reuses that on-screen result until the drafted context
changes. The estimate runs only when Load or Estimate is clicked, so the normal
model list stays fast; the estimate requires the host agent because the CLI
runs on the model host.

### Smoke-test a loaded model

Each **Loaded** row in the Models tab has a **Smoke test** button. One click
sends a fixed, tiny chat prompt (`Reply with exactly: pong`, 32 output tokens)
with a 20-second budget and reports the assistant reply, end-to-end latency,
HTTP status, and the route used. The test never runs on page load or inventory
refresh.

Route selection is automatic:

- If the model has a LiteLLM alias, the test calls
  `/v1/chat/completions` through the first matching alias with the service's
  stored LiteLLM key. This is the path client applications use and works while
  LM Studio is agent-only on loopback.
- If the model is not routed, the test calls LM Studio directly with
  `lmstudio_base_url`. This requires the Panel itself to reach LM Studio; when
  only the host agent can, the result says to route the model through LiteLLM
  first.

Probe failures are returned as displayable results rather than generic API
errors. The panel shows the route, latency, and HTTP status, plus a specific
message for a missing LiteLLM key, an invalid alias, a model the gateway or
LM Studio cannot find (404), authentication (401/403), rate limiting (429), an
upstream 5xx, a timeout, or an empty assistant reply. A 200 response with no
visible assistant text usually means the model spent the token budget in
reasoning output or its chat template needs attention.

The host agent's own `models.load_timeout_ms` (180000 ms by default) bounds its
background load and unload, and the Models tab shows that effective value. The
Panel's `agent_model_load_timeout_ms` applies only to direct loads; a direct
unload uses a fixed 15-second timeout. A timed-out load or unload reports its
own message, so an unload is not described as still loading.

Without an agent, the Panel calls LM Studio directly and holds the request open
until the model is in memory. That path needs nginx
`fastcgi_read_timeout`/`fastcgi_send_timeout` and PHP-FPM
`request_terminate_timeout` above `agent_model_load_timeout_ms`, because reverse
proxies have their own limits (Cloudflare cuts proxy reads at 100 s). If a
direct request is cut early, the UI reports a failure, but LM Studio may still
finish the load; the Models tab shows the real state after a refresh.

The same commands remain the way to load outside the Panel:

```bash
lms ls --json                       # downloaded models and exact ids
lms ps --json                       # currently loaded models
lms load google/gemma-4-e4b --ttl 1800 --context-length 8192
lms load qwen/qwen3.8-27b --gpu max --identifier local-llm
lms unload --all
```

Defaults that explain the behaviour you see:

- **JIT loading** is on, so the first request for a model loads it without a
  manual `lms load`.
- **Idle TTL** defaults to 60 minutes; a model unloads after that without
  traffic. `--ttl` on a request or load overrides it.
- **Auto-evict** unloads a previously JIT-loaded model before loading another,
  which is why switching models can unload the first one.

So a `local-llm` request can show up as `qwen/qwen3.8-27b` in `lms ps` seconds
later, and disappear an hour after the last call. That is expected, not a leak.

## Testing

One command, no key printing:

```bash
npm run test:llm                 # public URL from client.env, includes a chat
npm run test:llm -- --local      # loopback LiteLLM, no Access headers
npm run test:llm -- --public     # LLM_BASE_URL plus Access headers when set
npm run test:llm -- --no-chat    # readiness and models only; loads nothing
npm run test:llm -- --help
LLM_CHECK_CHAT_TIMEOUT=600 npm run test:llm   # slow first load of a large model
```

It reads `$LLM_HOME/client.env` (override with `LLM_CLIENT_ENV`), refuses a
bundle that others can read, and defaults to `http://127.0.0.1:4000/v1` when no
`LLM_BASE_URL` is set. `--public` always sends the Access headers when the
token is present; `--local` never does; auto mode sends them only when the base
is not loopback.

It checks `/health/readiness`, `/v1/models`, and one completion using
`LLM_MODEL` (falling back to the first listed alias). When
`LITELLM_MANAGEMENT_KEY` is set it prints the alias-to-upstream map, and when
`lms` is on `PATH` it reports LM Studio's loaded and on-disk counts. The map and
LM Studio inventory are informational: a failed map fetch prints `INFO` and
does not fail the run.

`LLM_CHECK_TIMEOUT` (default 20 s) and `LLM_CHECK_CHAT_TIMEOUT` (default 300 s)
set request timeouts and must be positive integers. Exit codes: `0` pass, `1`
failed check, `2` setup problem (missing tool or base, invalid timeout,
unreadable `client.env`, or unsafe bundle permissions).

Other tools:

- `~/Library/Application Support/NuLaunchpad/llm/smoke-openwebui.sh` — LiteLLM
  readiness plus Open WebUI sign-in and model listing (needs Open WebUI on
  `127.0.0.1:3000`).
- `npm run test:php` — the extension's gateway and key code.
- `scripts/litellm-smoke.sh` — only for a Docker Panel (`nuframe-panel-panel-1`);
  it exits 2 against the native Panel on `oracle`.
- `http://127.0.0.1:4000/ui` — virtual keys, spend, model info.

## Troubleshooting

| Symptom | Likely cause | Check |
| --- | --- | --- |
| `403` with `cf-access-domain` header | Missing or wrong Access service token | Token pairs in `client.env`; Access policy includes the service token |
| `401` from LiteLLM | Missing, revoked or expired virtual key | `GET /v1/models` with the key; key list in the UI |
| `400 model_not_found` | Requested alias is not in `model_list` (unscoped or master key) | `/v1/models` and `/model/info` |
| `403 key_model_access_denied` | Alias is outside this virtual key's model allowlist | The key's `models` list; `/v1/models` with that key |
| `500` / upstream error on chat | LM Studio down or model id mismatch | `curl 127.0.0.1:1234/v1/models`, `lms ls --json` |
| First request very slow | JIT loading a large model | `lms ps`, LM Studio server log |
| `429` | Virtual-key budget or rate limit | Key spend in the UI |
| Chat works locally, `403` publicly | Access layer, not LiteLLM | Re-run with `--local` to isolate |
| Exit `2` mentioning `client.env is mode` | Bundle is group/world-readable | `chmod 600` on `client.env` |

## Security notes

- `client.env`, `litellm.env` and the LiteLLM database are the trust boundary.
  Do not commit them, paste them into issues, or pass keys as CLI arguments.
  The smoke test enforces mode `0600` on `client.env`.
- `LITELLM_MANAGEMENT_KEY` is a Management key, not the master key. It can read
  `/model/info`; keep it out of client bundles you share.
- The master key bypasses per-key model scoping. Keep it server-side; clients
  get virtual keys.
- `litellm.yaml` holds `api_base` and model ids, never a plaintext key.
