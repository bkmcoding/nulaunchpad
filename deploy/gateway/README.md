# Public AI gateway templates

These files define the public edge for the local LLM, Whisper/TTS, and ComfyUI
services. They are deployment templates, not runtime code shipped in
`nulaunchpad.pteroext`.

The topology is:

```text
Client
  |  HTTPS + Cloudflare Access service token
  v
Cloudflare edge (Access application)
  |  outbound-only Cloudflare Tunnel
  v
cloudflared -> http://127.0.0.1:18080 (gateway) and 127.0.0.1:18081 (ComfyUI)
  v
Caddy gateway (127.0.0.1:18080; per-client Basic keys + limits)
  |-- /v1/audio/transcriptions -> whisper.cpp 127.0.0.1:8082/inference
  |-- /v1/audio/speech         -> LiteLLM 127.0.0.1:4000/v1/audio/speech
  |-- /v1/chat/completions     -> LiteLLM 127.0.0.1:4000/v1/chat/completions
  |-- /v1/embeddings           -> LiteLLM 127.0.0.1:4000/v1/embeddings
  |-- /v1/models               -> LiteLLM 127.0.0.1:4000/v1/models
  |-- /api/v0/models           -> LM Studio 127.0.0.1:1234/api/v0/models
  `-- everything else          -> LiteLLM (Admin UI, management API, /metrics)

comfy.example.com -> Caddy ComfyUI listener (127.0.0.1:18081; runs as comfyui)
  |  Basic auth "comfyui"
  |-- /upload/*  (32 MB) ---------------------------> ComfyUI Unix socket
  |-- /prompt    (4 MB) -> queue guard Unix socket -> ComfyUI Unix socket
  |-- /ws       (WebSocket upgrade) ----------------> Unix socket
  |   /comfy/ws (alias -> /ws) ----------------------> Unix socket
  `-- other paths (8 MB) ---------------------------> Unix socket
```

Caddy gateway and the dedicated ComfyUI Caddy listener expose public-style
HTTP endpoints, and both bind loopback. ComfyUI itself has no TCP listener: it
binds a mode-0600 Unix socket in a mode-0700 directory owned by `comfyui`.
The template avoids `8080` because that port is an existing SSH forward on the
reference Mac. cloudflared is the only ingress. LiteLLM, whisper.cpp, the TTS
server, and llama.cpp bind `127.0.0.1`; none should be added to the host-agent
allowlist.

## Files

| File | Purpose |
| --- | --- |
| `caddy/Caddyfile` | Production gateway routes: caller-key pass-through for chat, embeddings and models, Basic keys for audio, LM Studio's inventory, per-IP rate limits, route body caps, active health checks, and loopback-only listener |
| `openai-edge/` | Cloudflare Worker edge: publishes LiteLLM chat, embeddings and model routes plus LM Studio's model inventory on an Access-free hostname, checking the caller's key with LiteLLM first and rate limiting per key; Python tests run against a local mock origin |
| `caddy/build.sh` | Builds a pinned custom Caddy binary containing the `rate_limit` plugin |
| `caddy/README.md` | Custom build, rate limits, key generation/rotation, TLS assumptions, health checks, and validation |
| `caddy/client-key.sh` | Generates or rotates a gateway client key and its bcrypt hash |
| `caddy/install-macos.sh` | Installs the gateway as a per-user LaunchAgent: origin tree, rendered plist, validation, start and reload, uninstall |
| `caddy/run-caddy.sh` | launchd entry point: loads `gateway.env`, requires the `rate_limit` module, execs the installed binary |
| `caddy/launchd/com.nulaunchpad.llm-caddy.plist` | LaunchAgent template rendered by `install-macos.sh` |
| `litellm/config.yaml` | Loopback LiteLLM models for llama.cpp chat and the TTS server |
| `cloudflared/config.yml` | Tunnel ingress from both public hostnames to the two Caddy listeners; install it as `~/.cloudflared/config.yml` (or `/etc/cloudflared/config.yml`) and restart cloudflared |
| `cloudflare/access-application.json` | Gateway Access application plus human and per-client service-token policies |
| `cloudflare/access-comfyui-application.json` | Dedicated ComfyUI Access application for humans and the `comfyui` service token |
| `comfyui/` | Dedicated macOS user, Unix-socket ComfyUI, Caddy listener, launchd jobs, queue guard, retention pruner, and provisioning script |
| `gateway.env.example` | Gateway Caddy and LiteLLM runtime variables; copy to `gateway.env` and mode `0600` |
| `comfyui/comfyui.env.example` | ComfyUI-only Caddy Basic hash; copy to `comfyui.env`, owned by `comfyui`, mode `0600` |
| `cloudflare/cloudflare.env.example` | API credentials and tunnel values for one-off provisioning commands |

The real `gateway.env`, `cloudflare.env`, and tunnel credential JSON files are
ignored by Git. Never put a client key, LiteLLM master key, Cloudflare API token,
or service-token secret in a checked-in file.

## Client keys and TLS

The gateway has two independent Basic clients. `client-a` can transcribe,
synthesize, chat, and list models; `client-b` can synthesize only. The dedicated
ComfyUI key is on its own Caddy listener and is not valid here.

Generate a key without writing a secret into the repository:

```bash
deploy/gateway/caddy/client-key.sh generate client-a
```

Put the printed bcrypt hash in the private `gateway.env`, give the plaintext key
to the client through a secret channel, and restart Caddy. Rotation uses the same
helper:

```bash
deploy/gateway/caddy/client-key.sh rotate client-a
```

Caddy has no online key store; restart is required so the process reads the new
environment. See [`caddy/README.md`](caddy/README.md) for the complete rotation
checklist.

Public TLS is terminated at Cloudflare. `cloudflared` connects to this listener
over loopback HTTP at `127.0.0.1:18080`; Caddy deliberately has `auto_https off`
and no origin certificate. Keep the port loopback-only and do not point a public
DNS record at it. The Caddy admin endpoint is loopback-only on port `2019`.

`/health` is a Caddy liveness check and returns `200` even when an upstream is
down. The Caddyfile also performs active health checks against whisper.cpp
`/health` and LiteLLM `/health/readiness` every 30 seconds with a 5 second
timeout. Check those upstream endpoints directly when diagnosing a route.

## Validation

Run these from the repository root before deploying. The gateway Caddyfile
needs the plugin-enabled binary built by `caddy/build.sh`; stock Caddy does not
include `rate_limit`.

```bash
# Build a pinned custom binary (requires Go and xcaddy).
deploy/gateway/caddy/build.sh /tmp/caddy-ratelimit
/tmp/caddy-ratelimit list-modules | grep '^http.handlers.rate_limit$'

# Gateway Caddy syntax; export both client hashes and LITELLM_MASTER_KEY first.
/tmp/caddy-ratelimit validate --config deploy/gateway/caddy/Caddyfile --adapter caddyfile

# Key helper syntax only; this does not generate or store a key.
bash -n deploy/gateway/caddy/client-key.sh

# ComfyUI Caddy syntax; export COMFYUI_BCRYPT_HASH first.
caddy validate --config deploy/gateway/comfyui/Caddyfile --adapter caddyfile

# JSON syntax.
jq empty \
  deploy/gateway/cloudflare/access-application.json \
  deploy/gateway/cloudflare/access-comfyui-application.json

# LiteLLM config parse and startup on a free loopback port.
set -a
. /path/to/gateway.env
set +a
litellm --config deploy/gateway/litellm/config.yaml --host 127.0.0.1 --port 4000

# cloudflared ingress rules; credentials are not needed for validation.
cloudflared tunnel --config deploy/gateway/cloudflared/config.yml ingress validate

# ComfyUI isolation helpers.
plutil -lint deploy/gateway/comfyui/launchd/*.plist
bash -n deploy/gateway/comfyui/provision-macos.sh deploy/gateway/comfyui/run-caddy.sh
python3 -m py_compile deploy/gateway/comfyui/queue_guard.py deploy/gateway/comfyui/prune.py deploy/gateway/comfyui/comfyui_unix.py
python3 deploy/gateway/comfyui/test_queue_guard.py
CADDY_BIN=/path/to/caddy \
  python3 deploy/gateway/comfyui/test_ws_rewrite.py
```

The full deployment and acceptance sequence for the gateway is in
[`docs/gateway-deployment.md`](../../docs/gateway-deployment.md). The concrete
public-route failure matrix, including rate-limit, WebSocket, and image tests,
is in
[`docs/gateway-verification-plan.md`](../../docs/gateway-verification-plan.md).
ComfyUI has a separate trust boundary and runbook in
[`docs/comfyui-isolation.md`](../../docs/comfyui-isolation.md).

## Boundaries

- Cloudflare Access authenticates the edge. Caddy authorizes the individual
  client and service. Neither layer replaces the other.
- Caddy Basic auth is not Bearer-token auth. Clients must send
  `Authorization: Basic ...`; the stock OpenAI SDK's `api_key` sends Bearer and
  will not work without a custom header or a forward-auth layer.
- The templates do not validate the Cloudflare Access JWT at the origin. The
  loopback bind and Caddy key check are the compensating controls. Add origin
  JWT validation before exposing Caddy beyond the tunnel.
- Caddy rate and rolling 24-hour request limits are in-memory and reset on
  restart. They are abuse controls, not durable billing quotas. Use Cloudflare
  edge rate limiting for volumetric traffic and a database-backed LiteLLM
  deployment for durable spend/quota accounting.
- ComfyUI queue depth is enforced by a loopback admission guard, not by ComfyUI.
  Caddy sends `/prompt` through the guard, which holds a process-wide lock
  across the `/queue` check and the upstream `/prompt` response. The bound is
  atomic for that single guard path; custom-node submissions inside ComfyUI and
  multiple guard processes are outside it.
- Output retention is file-based and only covers the configured output/temp
  trees; it does not prune ComfyUI history or workflow metadata.
