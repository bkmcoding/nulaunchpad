# Public AI Gateway Deployment Runbook

**Status:** deployment template. Nothing in this runbook is applied by the
NuLaunchpad extension or the host agent.

**Scope:** expose the local LLM, Whisper/TTS, and ComfyUI services through
separate Cloudflare hostnames, with Cloudflare Access at the edge and separate
loopback Caddy listeners at the origin. ComfyUI has its own isolation runbook in
[`docs/comfyui-isolation.md`](comfyui-isolation.md). The templates live in
[`deploy/gateway/`](../deploy/gateway/).

**Out of scope:** creating or downloading models, installing the local AI
services, public DNS changes made by automation, and host-agent control of the
gateway. The host agent manages local launchd jobs; it does not manage public
routing.

## 1. Topology

```text
Client
  |  HTTPS + Cloudflare Access service token
  v
Cloudflare edge (Access application for gateway.example.com)
  |  outbound-only Tunnel
  v
cloudflared -> http://127.0.0.1:18080 (gateway) and 127.0.0.1:18081 (ComfyUI)
  v
Caddy gateway (127.0.0.1:18080; per-client Basic keys + limits)
  |-- /v1/audio/transcriptions -> 127.0.0.1:8082/inference
  |-- /v1/audio/speech         -> 127.0.0.1:4000/v1/audio/speech
  |-- /v1/chat/completions     -> 127.0.0.1:4000/v1/chat/completions
  `-- /v1/models               -> 127.0.0.1:4000/v1/models

comfy.example.com
  |  separate Access app + Caddy key "comfyui"
  v
Caddy ComfyUI listener (127.0.0.1:18081; runs as comfyui)
  |-- /upload/*  (32 MB) -> ComfyUI Unix socket
  |-- /prompt    (4 MB) -> queue guard Unix socket -> ComfyUI Unix socket
  |-- /ws       (WebSocket) -> Unix socket
  |   /comfy/ws (alias for /ws) -> Unix socket
  `-- other paths (8 MB) -> Unix socket
```

Caddy gateway and the dedicated ComfyUI Caddy listener are the only
public-style HTTP listeners, and both bind loopback. cloudflared is the only
ingress. LiteLLM, whisper.cpp, the TTS server, and llama.cpp bind `127.0.0.1`;
none of them belongs on `0.0.0.0` or in the host-agent allowlist. ComfyUI has no
TCP listener at all: it binds a mode-0600 Unix socket in a mode-0700 directory
owned by the `comfyui` account.

### TLS assumptions

- Public clients use `https://<gateway-hostname>`. Cloudflare terminates public
  TLS at the edge; the certificate is not installed on this host.
- `cloudflared` connects to Caddy over loopback HTTP, not HTTPS. Caddy has
  `auto_https off` and intentionally has no `tls` directive or certificate.
- Caddy listens only on `127.0.0.1:18080`. Do not bind it to `0.0.0.0`, publish
  it in DNS, or open it in the host firewall. The loopback bind is part of the
  origin boundary.
- The Caddy admin endpoint is loopback-only on `127.0.0.1:2019`; it is not a
  public API. The `Strict-Transport-Security` response header applies to public
  HTTPS responses and does not secure a direct loopback HTTP request.
- Cloudflare Access is the edge authentication layer. Caddy Basic auth is a
  separate origin authorization layer; neither replaces the other.
- If the tunnel is ever changed to an `https://127.0.0.1:18080` service, add a
  separately managed origin certificate and trust configuration. The checked-in
  tunnel config uses HTTP for this loopback hop.

## 2. Preconditions

- Both the gateway and ComfyUI hostnames are in a Cloudflare zone, and Zero
  Trust is enabled.
- `cloudflared` and LiteLLM 1.109 or newer are installed.
- Caddy 2.11 or newer is installed **with the `rate_limit` module**. The stock
  binary does not include it; build it with `deploy/gateway/caddy/build.sh` on a
  host with Go and `xcaddy`, or install a prebuilt, pinned custom binary.
- The local services are running and healthy:

  | Service | Listener | Readiness |
  | --- | --- | --- |
  | llama.cpp | `127.0.0.1:9931` | `GET /health` |
  | whisper.cpp | `127.0.0.1:8082` | `GET /health` |
  | TTS | `127.0.0.1:8000` | `GET /health`, plus OpenAI `/v1/audio/speech` |
  | ComfyUI | Unix socket `/Users/Shared/nulaunchpad/comfyui/run/comfyui.sock` | `sudo -u comfyui /usr/bin/curl --unix-socket ... /system_stats` |

- Ports `18080`, `18081`, `4000`, `2019`, and `20241` are free. There is no TCP
  listener on `8188` or `8189`; ComfyUI and the queue guard use mode-0600 Unix
  sockets. The gateway deliberately does not use `8080`; that port is an
  existing SSH forward on the reference Mac.
- You have a Cloudflare API token with **Access: Apps and Policies: Edit**,
  **Access: Service Tokens: Edit**, and permission to read identity providers.
- You have an identity provider configured in Zero Trust for human access.

Port `8082` is used for whisper.cpp because `8080` and `8081` were already bound
by an SSH forward during the original inventory. Change the Caddy upstream if
your deployment differs.

## 3. Install the local configuration

Use the checked-in templates as the source of truth. Do not edit the copies in
this repository with real secrets.

```bash
cd /path/to/nulaunchpad

GATEWAY_HOME="$HOME/Library/Application Support/NuLaunchpad/gateway"
install -d -m 700 "$GATEWAY_HOME"

# Build a pinned Caddy with the rate_limit plugin. The stock Caddy binary will
# reject the gateway Caddyfile because it has no rate_limit directive.
deploy/gateway/caddy/build.sh /tmp/caddy-ratelimit

# Lay out the origin tree, install the binary, seed gateway.env with the
# template, and render the LaunchAgent. --no-start leaves it unloaded until the
# placeholders below are replaced. This Caddyfile is gateway-only; ComfyUI has
# its own listener and Caddyfile.
deploy/gateway/caddy/install-macos.sh --binary /tmp/caddy-ratelimit --no-start

install -m 644 deploy/gateway/litellm/config.yaml "$GATEWAY_HOME/litellm.yaml"
```

Edit `gateway.env` and replace every placeholder. The gateway has two
per-client Basic accounts:

| User | Allowed through this Caddy listener | Limits |
| --- | --- | --- |
| `client-a` | `/v1/audio/transcriptions`, `/v1/audio/speech`, `/v1/chat/completions`, `/v1/models` | transcription 10/min, 300/day; speech 30/min, 1,000/day; LLM/models 60/min, 2,000/day |
| `client-b` | `/v1/audio/speech` | speech 30/min, 1,000/day |

The pre-auth IP guard allows 120 requests/minute per client IP using the
Cloudflare `CF-Connecting-IP` header; Caddy's raw remote address would collapse
all tunneled clients to `127.0.0.1`. The rate/quota state is in memory and resets
on a Caddy restart; see
[`../deploy/gateway/caddy/README.md`](../deploy/gateway/caddy/README.md).

Generate each key and hash with the checked-in helper instead of putting a key
in shell history:

```bash
deploy/gateway/caddy/client-key.sh generate client-a
deploy/gateway/caddy/client-key.sh generate client-b
```

Put each printed hash in the matching `CLIENT_A_BCRYPT_HASH` or
`CLIENT_B_BCRYPT_HASH` value, and store the plaintext client key in a password
manager. The script does not edit `gateway.env` or restart anything.

The ComfyUI Basic key is separate: generate it and put its hash in `comfyui.env`
as described in [`comfyui-isolation.md`](comfyui-isolation.md). Generate the
LiteLLM master key:

```bash
openssl rand -base64 48
```

Put it in `LITELLM_MASTER_KEY`. Caddy injects this key upstream; clients never
see it.

```bash
chmod 600 "$GATEWAY_HOME/gateway.env"

# Load the agent now that every placeholder is a real value.
launchctl bootstrap "gui/$(id -u)" \
  "$HOME/Library/LaunchAgents/com.nulaunchpad.llm-caddy.plist"
```

The `gateway.env` values are sourced by the shell; the single quotes around the
bcrypt hashes and the master key preserve literal `$` and other characters.

## 4. Start LiteLLM

LiteLLM provides the LLM and TTS model mapping. It is not used for whisper.cpp
transcription; Caddy talks to whisper.cpp directly because LiteLLM cannot map
`/v1/audio/transcriptions` to `/inference`.

```bash
set -a
. "$GATEWAY_HOME/gateway.env"
set +a

litellm \
  --config "$GATEWAY_HOME/litellm.yaml" \
  --host 127.0.0.1 \
  --port 4000
```

Verify it from the same host:

```bash
curl -fsS http://127.0.0.1:4000/health/readiness
curl -fsS http://127.0.0.1:4000/v1/models \
  -H "Authorization: Bearer $LITELLM_MASTER_KEY"
```

Directly test chat and TTS before putting Caddy in front:

```bash
curl -fsS http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $LITELLM_MASTER_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"ping"}],"max_tokens":16}'

curl -fsS http://127.0.0.1:4000/v1/audio/speech \
  -H "Authorization: Bearer $LITELLM_MASTER_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-tts","input":"gateway test","voice":"alloy","response_format":"wav"}' \
  -o /tmp/gateway-test.wav
```

If TTS returns a model-not-found error, add a model alias `tts-1` on the TTS
server or change `litellm/config.yaml` to the model name that the TTS server
accepts.

## 5. Start Caddy

Caddy is the origin authorization layer. It validates the per-client Basic key,
applies per-IP and per-client rate/quota limits, enforces route body caps, strips
client credentials, and injects the LiteLLM master key only for LLM and TTS
routes. The production Caddyfile, custom build, key commands, TLS assumptions,
and health check details are collected in
[`../deploy/gateway/caddy/README.md`](../deploy/gateway/caddy/README.md).

Use the plugin-enabled binary installed in section 3. A stock `caddy` binary will
fail with `unrecognized directive: rate_limit`:

```bash
set -a
. "$GATEWAY_HOME/gateway.env"
set +a

"$GATEWAY_HOME/bin/caddy" validate \
  --config "$GATEWAY_HOME/Caddyfile" --adapter caddyfile

# Usually started by its LaunchAgent (section 3). For a foreground test, stop
# the agent first so the two cannot race for the port.
launchctl bootout "gui/$(id -u)/com.nulaunchpad.llm-caddy" 2>/dev/null || true
"$GATEWAY_HOME/run-caddy.sh"
```

Local checks. Read both plaintext keys from the password manager into this
shell; do not put them in a file:

```bash
read -rsp 'client-a key: ' CLIENT_A_KEY; echo
read -rsp 'client-b key: ' CLIENT_B_KEY; echo

# No credentials: 401.
curl -sS -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:18080/v1/audio/transcriptions \
  -F file=@/tmp/sample.wav -F model=local-whisper

# client-a can transcribe and synthesize.
curl -sS -u "client-a:$CLIENT_A_KEY" \
  http://127.0.0.1:18080/v1/audio/transcriptions \
  -F file=@/tmp/sample.wav -F model=local-whisper -F response_format=json

# client-b can synthesize but cannot transcribe.
curl -sS -u "client-b:$CLIENT_B_KEY" \
  http://127.0.0.1:18080/v1/audio/speech \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-tts","input":"hello","voice":"alloy"}' \
  -o /tmp/client-b.wav

curl -sS -o /dev/null -w '%{http_code}\n' \
  -u "client-b:$CLIENT_B_KEY" \
  http://127.0.0.1:18080/v1/audio/transcriptions \
  -F file=@/tmp/sample.wav
# Expected: 401.

# Rate limit: /v1/models allows 60 requests per rolling minute for client-a.
# The 61st request in the same window returns 429 with Retry-After. Restart
# Caddy first if you need a clean in-memory window. Do not run this against a
# client that is already near its quota.
for i in $(seq 1 61); do
  curl -sS -o /dev/null -w "models-$i %{http_code}\n" \
    -u "client-a:$CLIENT_A_KEY" \
    http://127.0.0.1:18080/v1/models
done
```

Confirm the listener is loopback-only:

```bash
lsof -nP -iTCP:18080 -sTCP:LISTEN
# Must show 127.0.0.1:18080, never *:18080 or 0.0.0.0:18080.
```

The ComfyUI listener is separate. It binds `127.0.0.1:18081`, runs as the
`comfyui` account, and proxies to the Unix socket configured in
[`comfyui-isolation.md`](comfyui-isolation.md). Do not add ComfyUI routes to the
gateway Caddyfile.

## 6. Create the Cloudflare Tunnel

```bash
cloudflared tunnel login
cloudflared tunnel create nulaunchpad-gateway
cloudflared tunnel list
```

Record the tunnel UUID. The command prints the credentials path, normally
`~/.cloudflared/<uuid>.json`. Do not commit that file.

Create a private copy of the tunnel config and replace the UUID and hostname:

```bash
TUNNEL_ID='<uuid>'
GATEWAY_HOSTNAME='gateway.example.com'
COMFY_HOSTNAME='comfy.example.com'

sed \
  -e "s/00000000-0000-0000-0000-000000000000/$TUNNEL_ID/g" \
  -e "s/comfy.example.com/$COMFY_HOSTNAME/g" \
  -e "s/gateway.example.com/$GATEWAY_HOSTNAME/g" \
  deploy/gateway/cloudflared/config.yml > /tmp/cloudflared-config.yml
```

Validate the ingress rules:

```bash
cloudflared tunnel --config /tmp/cloudflared-config.yml ingress validate
```

Install the config and credentials outside the repository:

```bash
sudo install -d -m 700 /etc/cloudflared
sudo install -m 600 /tmp/cloudflared-config.yml /etc/cloudflared/config.yml
sudo install -m 600 "$HOME/.cloudflared/$TUNNEL_ID.json" \
  "/etc/cloudflared/$TUNNEL_ID.json"
```

Do not create the DNS route yet. The hostname must not resolve until the Access
application exists; otherwise the origin is reachable with only the Caddy key.
Continue with section 7, then route DNS and start the tunnel.

Do not open inbound ports `80`, `443`, `18080`, `18081`, `4000`, `8082`,
`8188`, or `8189` in the host firewall. The Tunnel is outbound-only.

## 7. Create the Access application and service tokens

Source the Cloudflare-only environment in a private shell:

```bash
set -a
. deploy/gateway/cloudflare/cloudflare.env
set +a
```

Create one service token per client:

```bash
for CLIENT in client-a client-b comfyui; do
  curl -sS -X POST \
    "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/access/service_tokens" \
    -H "Authorization: Bearer $CF_API_TOKEN" \
    -H 'Content-Type: application/json' \
    --data "{\"name\":\"$CLIENT\",\"duration\":\"8760h\"}" |
    tee "/tmp/$CLIENT-token.json"
done
```

Each response contains:

- `result.id` — use this as the Access policy `token_id`;
- `result.client_id` — send as `CF-Access-Client-Id`;
- `result.client_secret` — send as `CF-Access-Client-Secret`; it is shown only
  once.

Store each `client_id`/`client_secret` pair in the client's password manager.
Do not put them in `gateway.env`.

List the identity provider ID for human access:

```bash
curl -sS \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/access/identity_providers" \
  -H "Authorization: Bearer $CF_API_TOKEN"
```

Build the application JSON without editing the checked-in template:

```bash
IDP_ID='<identity-provider-id>'
ADMIN_EMAIL='admin@example.com'
CLIENT_A_TOKEN_ID='<client-a result.id>'
CLIENT_B_TOKEN_ID='<client-b result.id>'

jq \
  --arg domain "$GATEWAY_HOSTNAME" \
  --arg idp "$IDP_ID" \
  --arg email "$ADMIN_EMAIL" \
  --arg a "$CLIENT_A_TOKEN_ID" \
  --arg b "$CLIENT_B_TOKEN_ID" \
  '.domain = $domain
   | .allowed_idps = [$idp]
   | .policies[0].include[0].email.email = $email
   | .policies[1].include[0].service_token.token_id = $a
   | .policies[2].include[0].service_token.token_id = $b' \
  deploy/gateway/cloudflare/access-application.json > /tmp/access-application.json
```

Create the application:

```bash
curl -sS -X POST \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/access/apps" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -H 'Content-Type: application/json' \
  --data @/tmp/access-application.json |
  tee /tmp/access-application-response.json
```

Confirm `success` is true and record the application ID. If your account rejects
inline policies, create the application with `policies` removed, then POST the
three policy objects to
`/accounts/$CF_ACCOUNT_ID/access/apps/<app-id>/policies` individually.

The human policy uses a single email address. Replace it with a group or email
domain rule only after confirming the account's Access rule shape. Enforce MFA
at the identity provider; the template does not add an MFA `require` rule.

### Create the ComfyUI Access application

ComfyUI has its own hostname and does not reuse the gateway application policy.
Build its application from the dedicated template:

```bash
COMFYUI_TOKEN_ID='<comfyui result.id>'

jq \
  --arg domain "$COMFY_HOSTNAME" \
  --arg idp "$IDP_ID" \
  --arg email "$ADMIN_EMAIL" \
  --arg token "$COMFYUI_TOKEN_ID" \
  '.domain = $domain
   | .allowed_idps = [$idp]
   | .policies[0].include[0].email.email = $email
   | .policies[1].include[0].service_token.token_id = $token' \
  deploy/gateway/cloudflare/access-comfyui-application.json \
  > /tmp/access-comfyui-application.json

curl -sS -X POST \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/access/apps" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -H 'Content-Type: application/json' \
  --data @/tmp/access-comfyui-application.json |
  tee /tmp/access-comfyui-response.json
```

The full ComfyUI account, filesystem, queue, upload, retention, and verification
procedure is in [`docs/comfyui-isolation.md`](comfyui-isolation.md).

### Route DNS and start cloudflared

With the Access application in place, create the DNS route:

```bash
cloudflared tunnel route dns nulaunchpad-gateway "$GATEWAY_HOSTNAME"
cloudflared tunnel route dns nulaunchpad-gateway "$COMFY_HOSTNAME"
```

Run the tunnel in the foreground for the first test:

```bash
cloudflared tunnel --config /etc/cloudflared/config.yml run
```

A request without Access credentials should be redirected to the Access login
page or rejected; it must not reach Caddy. Stop the foreground process with
Ctrl-C, then install the service:

```bash
sudo cloudflared service install
```

## 8. End-to-end acceptance

The concrete public-route failure matrix — no credentials, wrong service token,
wrong LiteLLM key, stopped upstreams, oversized requests, rate limits, and
ComfyUI WebSocket/image retrieval — is in
[`gateway-verification-plan.md`](gateway-verification-plan.md). Use that plan for
a release gate; the checks below are the quick smoke test.

From outside the host, send both layers: Access service token and Caddy Basic key.

```bash
GATEWAY_HOSTNAME='gateway.example.com'
CF_ACCESS_CLIENT_ID='<client-a client_id>'
CF_ACCESS_CLIENT_SECRET='<client-a client_secret>'
CLIENT_A_KEY='<client-a plaintext key>'

# Access only, no Caddy key: expected 401 from Caddy.
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  "https://$GATEWAY_HOSTNAME/v1/models"

# Both layers: expected 200.
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -u "client-a:$CLIENT_A_KEY" \
  "https://$GATEWAY_HOSTNAME/v1/models"

# Transcription.
curl -sS \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -u "client-a:$CLIENT_A_KEY" \
  "https://$GATEWAY_HOSTNAME/v1/audio/transcriptions" \
  -F file=@/tmp/sample.wav \
  -F model=local-whisper \
  -F response_format=json

# TTS.
curl -sS \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -u "client-a:$CLIENT_A_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-tts","input":"gateway test","voice":"alloy","response_format":"wav"}' \
  "https://$GATEWAY_HOSTNAME/v1/audio/speech" \
  -o /tmp/gateway-public.wav
```

Also verify:

1. No Access credentials: Cloudflare redirects or rejects; Caddy is never hit.
2. Valid Access token but no Caddy key: 401 from Caddy.
3. `client-b` can call `/v1/audio/speech` but gets 401 on
   `/v1/audio/transcriptions`.
4. A direct connection to `http://<host>:18080` from another machine is refused.
5. Caddy access logs show `user_id=client-a` and do not contain
   `Authorization`, `CF-Access-Client-Secret`, or `Cf-Access-Jwt-Assertion`.
6. Cloudflare Access logs show the service-token identity and the application.

The `/health` route is a Caddy liveness response. It does not prove LiteLLM,
whisper.cpp, the TTS server, or ComfyUI is ready. Caddy also performs active
upstream checks: whisper.cpp at `/health`, and LiteLLM at `/health/readiness`,
every 30 seconds with a 5 second timeout. A failed check removes that upstream
from Caddy's pool; it does not change the static `/health` response.

## 9. Start, stop, and health

Start order:

1. llama.cpp, whisper.cpp, and TTS.
2. LiteLLM on `127.0.0.1:4000`.
3. Caddy gateway on `127.0.0.1:18080`.
4. ComfyUI, the queue guard, and the ComfyUI Caddy listener on `127.0.0.1:18081`.
5. cloudflared.

Stop in reverse order. Run LiteLLM and Caddy under launchd or systemd with the
environment file. For Caddy that is the `com.nulaunchpad.llm-caddy` agent
installed by `deploy/gateway/caddy/install-macos.sh`: it runs
`$GATEWAY_HOME/run-caddy.sh`, which refuses to start without
`$GATEWAY_HOME/bin/caddy` and the `rate_limit` module, so it cannot fall back to
a stock binary. Do not put secrets in `ProgramArguments`; the agent reads
`gateway.env` itself.

```bash
AGENT="gui/$(id -u)/com.nulaunchpad.llm-caddy"
launchctl print "$AGENT" | head -20   # state, pid, last exit status
launchctl kickstart -k "$AGENT"       # start or restart
launchctl bootout "$AGENT"            # stop
```

Readiness checks:

```bash
curl -fsS http://127.0.0.1:9931/health
curl -fsS http://127.0.0.1:8082/health
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:4000/health/readiness
sudo -u comfyui /usr/bin/curl --unix-socket \
  /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock \
  -fsS http://localhost/system_stats
sudo -u comfyui /usr/bin/curl --unix-socket \
  /Users/Shared/nulaunchpad/comfyui/run/queue-guard.sock \
  -fsS http://localhost/check
curl -fsS http://127.0.0.1:18080/health
curl -fsS -H 'Host: comfy.example.com' \
  -u "comfyui:$COMFYUI_KEY" http://127.0.0.1:18081/system_stats
cloudflared tunnel info nulaunchpad-gateway
```

`/health` is only Caddy liveness. To check an authenticated gateway route, use
both the Access token and the relevant Basic key, for example:

```bash
curl -fsS \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -u "client-a:$CLIENT_A_KEY" \
  "https://$GATEWAY_HOSTNAME/v1/models"
```

## 10. Rotation and recovery

### Rotate a Caddy client key

```bash
deploy/gateway/caddy/client-key.sh rotate client-a
```

1. Replace the matching hash in `gateway.env` with the printed hash.
2. Give the new plaintext key to the client through the normal secret channel.
3. Restart Caddy so the process loads the new environment.
4. Test the new key; confirm the old key returns `401`.
5. Remove the old key from the client and revoke it in the secret manager.

The restart is the cutover. Caddy has no online key store; a config reload alone
does not change the process environment. Schedule a short rotation window if
clients cannot refresh immediately.

### Rotate a Cloudflare Access service token

1. Create a replacement service token.
2. Add its `result.id` to the matching Access policy.
3. Deploy the new `client_id`/`client_secret` to the client.
4. Remove the old token from the policy and revoke it.

### Rotate the LiteLLM master key

1. Replace `LITELLM_MASTER_KEY` in `gateway.env`.
2. Restart LiteLLM.
3. Restart Caddy so the speech route's injected header uses the new value.
4. Test `/v1/audio/speech` through Caddy, and `/v1/models` with a caller key.

### Tunnel or Access outage

- If cloudflared is down, the public hostname fails closed.
- If Access is misconfigured, requests never reach Caddy; check the Access audit
  log before changing origin configuration.
- If Caddy is down, cloudflared returns a tunnel error; the loopback services
  remain unreachable from the internet.
- If LiteLLM is down, `/v1/chat/completions`, `/v1/models`, and
  `/v1/audio/speech` fail; `/v1/audio/transcriptions` and the separate ComfyUI
  origin continue to work.
- If whisper.cpp is down, transcription fails; TTS and ComfyUI are unaffected.

## 11. Known limitations

- **Bearer on the LLM routes, Basic on audio.** `/v1/chat/completions`,
  `/v1/models` and `/v1/embeddings` forward the caller's `Authorization` to
  LiteLLM unchanged, so a stock OpenAI SDK works and LiteLLM decides whether the
  key is valid. The audio routes still use Caddy's `basic_auth`: whisper.cpp has
  no key of its own and TTS is injected with the master key. Converting audio
  needs a `forward_auth` service/plugin that validates Bearer keys. The checked-in
  LiteLLM config has no database, so the only key it accepts today is the master
  key — add virtual keys before handing clients keys of their own.
- **No origin JWT validation.** Caddy does not verify `Cf-Access-Jwt-Assertion`.
  It relies on the loopback bind, the Tunnel, Access, and the Caddy key. Add
  origin JWT verification before allowing any other path to Caddy.
- **Double authentication.** API clients must present a Cloudflare service token
  and a Caddy Basic key. This is deliberate but operationally heavier than one
  credential.
- **Rate limits are in-memory.** The checked-in Caddy config applies per-IP and
  per-client rate limits plus rolling 24-hour request quotas, but Caddy keeps
  that state in process memory and a restart resets it. It is abuse protection,
  not durable billing accounting. The checked-in LiteLLM config has no database
  and therefore no virtual-key budgets, spend tracking, or `/key` management.
- **Basic-auth cost.** bcrypt runs on every authenticated request. Cost 12 is a
  compromise; cost 14 measured roughly one second per request in the test
  container. Use a forward-auth cache for high volume.
- **No body transformation.** Caddy sends the OpenAI multipart form to
  whisper.cpp unchanged. whisper.cpp ignores `model`; OpenAI-only fields may be
  ignored. Test any additional client fields.
- **TTS model alias.** The LiteLLM config expects the TTS server to accept
  `tts-1`. If it only accepts a repository-style model id, add an alias on the TTS
  server or change the LiteLLM model line.
- **ComfyUI is a separate origin.** It has its own Access application, Caddy
  Basic key, macOS service user, and hostname. The old `gateway.example.com/comfy/*`
  path is not a route. See [`docs/comfyui-isolation.md`](comfyui-isolation.md).
- **ComfyUI queue admission is guard-scoped.** Caddy routes `/prompt` through a
  loopback guard that holds a lock across the `/queue` check and the upstream
  `/prompt` response. Prompts submitted inside ComfyUI by custom nodes bypass
  that bound, and multiple guard processes must not share one ComfyUI instance.
- **ComfyUI retention is file-based.** The daily pruner only covers the private
  output and temp trees; it does not prune ComfyUI history or workflow metadata.
- **Payload caps are per route.** Gateway transcription allows 100 MB, speech
  1 MB, chat/model requests 4 MB, and unknown/health paths 1 MB/1 KB. ComfyUI
  uploads allow 32 MB, prompt JSON 4 MB, and other ComfyUI requests 8 MB.
  Increase the relevant route deliberately rather than removing the cap.

## 12. Rollback

1. Stop cloudflared, or delete the DNS routes for both hostnames.
2. Stop Caddy: `launchctl bootout "gui/$(id -u)/com.nulaunchpad.llm-caddy"`, or
   `deploy/gateway/caddy/install-macos.sh --uninstall` to remove the agent too.
3. Remove or disable the gateway and ComfyUI Access applications.
4. Stop the ComfyUI launchd jobs separately if the isolation host is being
   retired; see [`docs/comfyui-isolation.md`](comfyui-isolation.md).
5. Leave the loopback services running or stop them with the host-agent controls.
6. Remove `/etc/cloudflared/config.yml` and its credentials only after the tunnel
   is no longer needed; deleting the tunnel itself is a separate Cloudflare
   operation.
