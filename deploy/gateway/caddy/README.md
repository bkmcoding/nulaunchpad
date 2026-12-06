# Gateway Caddy

`Caddyfile` is the production gateway origin configuration. It listens only on
loopback, authenticates the audio routes with per-client Basic keys, passes the
caller's own LiteLLM key through on the chat, embeddings and model routes,
applies per-IP and per-client rate/quota limits, and forwards to the local
LiteLLM, LM Studio and whisper.cpp services. It is a template for installation
outside the repository; do not put real hashes or keys in it.

## Install as a per-user LaunchAgent (macOS)

`install-macos.sh` lays out the origin tree, renders the LaunchAgent, and starts
it. The listener is loopback-only and `gateway.env` belongs to the logged-in
user, so this is a per-user agent in `gui/<uid>`: no elevation, and no system
daemon.

| File | Purpose |
| --- | --- |
| `install-macos.sh` | Idempotent installer: copies this directory's Caddyfile and `run-caddy.sh`, installs the built binary, seeds `gateway.env`, validates, renders and loads the LaunchAgent. `--uninstall` removes only the agent |
| `run-caddy.sh` | launchd entry point: sources `gateway.env`, proves the binary has `rate_limit`, then `exec`s `bin/caddy run`. There is no silent fallback to a stock binary |
| `launchd/com.nulaunchpad.llm-caddy.plist` | LaunchAgent template; `install-macos.sh` replaces `__GATEWAY_HOME__` and `__HOME__` before loading it |

The installed tree, all under `GATEWAY_HOME` (default
`~/Library/Application Support/NuLaunchpad/gateway`):

```text
Caddyfile            0644
gateway.env          0600  private hashes and keys; never in Git
run-caddy.sh         0755
bin/caddy            0755  custom build with http.handlers.rate_limit
caddy.log                  agent stdout and stderr
```

```bash
deploy/gateway/caddy/build.sh /tmp/caddy-ratelimit
deploy/gateway/caddy/install-macos.sh --binary /tmp/caddy-ratelimit
```

`--no-start` writes the files and the plist without loading the agent, which is
what the deployment runbook does before the private values are in place. The
installer never overwrites an existing `gateway.env`: on a fresh install it
copies `../gateway.env.example`, says the placeholders must be replaced, and
skips config validation until they are. It does not touch LiteLLM, cloudflared,
or the Access application.

The tunnel ingress is a separate artifact: install
`../cloudflared/config.yml` as `~/.cloudflared/config.yml` (or
`/etc/cloudflared/config.yml` for a system service) and keep its
`http://127.0.0.1:18080` service pointing at this listener.

## Reload, restart, uninstall

```bash
GATEWAY_HOME="$HOME/Library/Application Support/NuLaunchpad/gateway"
AGENT="gui/$(id -u)/com.nulaunchpad.llm-caddy"

# Caddyfile change: reload keeps the process, its environment and its limits.
"$GATEWAY_HOME/bin/caddy" reload \
  --config "$GATEWAY_HOME/Caddyfile" --adapter caddyfile

# gateway.env change: the environment is read at start, so restart.
launchctl kickstart -k "$AGENT"

launchctl print "$AGENT" | head -20
tail -f "$GATEWAY_HOME/caddy.log"

# Unload and remove the agent; the install directory stays.
deploy/gateway/caddy/install-macos.sh --uninstall
```

A reload replaces the route graph but keeps the environment loaded at start,
which is why key rotation needs the restart. Rate-limit state survives a reload
and is lost on a restart.

## Per-client access and limits

| Basic user | Allowed gateway paths | Per-minute limit | Rolling 24-hour quota |
| --- | --- | --- | --- |
| `client-a` | `/v1/audio/transcriptions` | 10 | 300 |
| `client-a` | `/v1/audio/speech` | 30 | 1,000 |
| `client-b` | `/v1/audio/speech` | 30 | 1,000 |
| — (caller's LiteLLM key) | `/v1/chat/completions`, `/v1/models`, `/v1/embeddings` | 60 per IP | 2,000 per IP |
| — (edge-checked key) | `/api/v0/models` | top-level IP guard | — |
| `comfyui` | Not on this listener | Separate listener | Separate listener |

The top-level IP guard allows **120 requests per minute per client IP** before
authentication, so bad credentials and request floods are bounded before bcrypt
and the upstreams run. It keys on `CF-Connecting-IP`, which is the real client
address behind the Cloudflare Tunnel; keying on Caddy's raw remote address would
collapse all tunneled clients to `127.0.0.1`. IPv6 clients are grouped by `/64`
so cycling addresses does not create a fresh bucket. The listener must remain
loopback-only so clients cannot supply this header directly.

The limits are enforced by the
[`rate_limit`](https://github.com/mholt/caddy-ratelimit) Caddy plugin. A denied
request gets `429 Too Many Requests` with Caddy's `Retry-After` header. The
plugin does not add `X-RateLimit-*` headers.

The audio route zones use `{http.auth.user.id}`, which is populated by Caddy's
`basic_auth`. The chat, embeddings and model routes have no Basic auth, so their
zones key on the tunnel's `CF-Connecting-IP` instead — never on the raw
`Authorization` header, whose values would create unbounded buckets and may
expose credentials in diagnostic output. An empty identity would put every
request in one shared bucket, which is why the LLM zones do not use one. Keep
the pre-auth `CF-Connecting-IP` guard regardless of the credential type.

**This is abuse protection, not a billing ledger.** Rate-limit state is kept in
Caddy process memory, is preserved across a config reload, and resets on a Caddy
restart. A rolling 24-hour window is not a calendar-day budget. Use a
database-backed LiteLLM virtual-key budget or a Cloudflare edge rule if you need
durable spend/quota accounting.

`/api/v0/models` is LM Studio's own inventory, forwarded to `127.0.0.1:1234`
with the credential headers stripped and no Basic auth: LM Studio takes no key,
and the Cloudflare edge checks the caller's key against LiteLLM before it calls
this path. It relies on the pre-auth IP guard instead of its own quota.

Anything the client routes above do not claim is forwarded to LiteLLM
unchanged: its Admin UI (`/ui` and the `/litellm-asset-prefix/*` bundle),
`/metrics`, `/health/readiness`, and the management API that UI drives from the
browser (`/key`, `/user`, `/team`, `/organization`, `/budget`, `/tag`,
`/guardrails`, `/credentials`, `/policies`, `/utils`, `/cache`, `/spend`,
`/config`, `/sso`, `/openapi.json`).

There is deliberately no path list for this. The UI's surface is wide and moves
between LiteLLM releases; an enumeration drifts in both directions, hiding
pages that exist (`/tag`, `/guardrails`, `/credentials`, `/policies` were all
missing from the first attempt) and retaining prefixes that do not (`/docs`,
`/vendor`, `/assets`, `/favicon.ico`). LiteLLM decides what exists and
authorizes the caller itself, so an unknown path reaches its own `404` rather
than Caddy's.

The caller's credentials pass through untouched — the Admin UI sends the master
key from the browser, and `/metrics` is scraped with the same key (it answers
`401` without one). Cookies pass through too, since LiteLLM's own session may
use them; the Cloudflare lookup headers do not. Traffic here is not
rate-limited as a model call (the pre-auth IP guard still applies) and its body
cap is 16 MB so the UI's file and config uploads fit.

`/health` is a Caddy liveness response and does not require a gateway key. It is
still subject to the per-IP guard and has a 1 KB request-body cap. At the public
edge it is subject to Cloudflare Access, like the rest of the hostname. Every
other path is LiteLLM's, as described above.

The hashes come from the private `gateway.env`:

```dotenv
CLIENT_A_BCRYPT_HASH='$2a$12$...'
CLIENT_B_BCRYPT_HASH='$2a$12$...'
LITELLM_MASTER_KEY='sk-...'
```

`gateway.env` is ignored by Git and must be mode `0600`. The plaintext client
keys belong in a password manager or secret manager, never in this repository.

## Build Caddy with the rate-limit module

`rate_limit` is **not in the stock Caddy binary**. The Caddyfile will fail to
load with `unrecognized directive: rate_limit` unless Caddy is built with the
module.

The checked-in helper pins Caddy `v2.11.9` and
`github.com/mholt/caddy-ratelimit@v0.1.0`:

```bash
deploy/gateway/caddy/build.sh /tmp/caddy-ratelimit
/tmp/caddy-ratelimit list-modules | grep '^http.handlers.rate_limit$'
```

Requirements are a Go toolchain and `xcaddy`:

```bash
go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest
```

Install the resulting binary only after validating the config. Do not replace a
running Caddy until the new binary and config have passed the checks below.
Keep the custom build process reproducible; do not silently fall back to the
stock image.

## Abuse protections

| Protection | Value | Result |
| --- | --- | --- |
| Per-IP guard | 120/minute, IPv6 `/64` grouping | `429` before Basic auth |
| Per-client rates | 10–60/minute by route | `429` after Basic auth |
| Per-client quotas | 300–2,000 per rolling 24 hours | `429` after Basic auth |
| Request header size | 16 KiB | `431` |
| Transcription body | 100 MB | `413` |
| Speech body | 1 MB | `413` |
| Chat/model body | 4 MB | `413` |
| LiteLLM (UI and management) body | 16 MB | `413` |
| Health body | 1 KB | `413` |
| Request body read | 10 minutes total, 30-second stall timeout | connection aborted |
| Request header read | 10 seconds | connection aborted |
| Response stall | 2 minutes | connection aborted |
| Keep-alive idle | 2 minutes | connection closed |

The limits are deliberately conservative. Increase one route's values only
after measuring legitimate client behavior. The gateway removes
`CF-Connecting-IP` from upstream requests so a client cannot influence an
upstream's trusted-proxy handling.

The rate limiter is single-process/in-memory. If Caddy is ever run as multiple
processes or replicas, they do not share buckets and the effective limit is
multiplied; use the plugin's distributed mode with shared storage or move the
limit to the edge.

## Generate a key

Run from the repository root:

```bash
deploy/gateway/caddy/client-key.sh generate client-a
```

The script generates a random 32-byte Basic key, prints it once for transfer to
the client, and prints the matching `CLIENT_A_BCRYPT_HASH` line for
`gateway.env`. It does not edit files or restart Caddy. Repeat with `client-b`
for the speech-only client.

The Bcrypt cost defaults to 12. Set `BCRYPT_COST` only if you have measured the
latency tradeoff; higher values make every authenticated request more expensive.
Set `CADDY_BIN` if Caddy is not on `PATH`.

## Rotate a key

```bash
deploy/gateway/caddy/client-key.sh rotate client-a
```

Then:

1. Put the new hash in the private `gateway.env` and transfer the new plaintext
   key to the client through the normal secret channel.
2. Restart the Caddy service so it loads the new environment. A config reload
   alone does not change the process environment.
3. Verify the new key with the checks below; confirm the old key now returns
   `401`.
4. Remove the old key from the client and revoke it in the secret manager.

The restart is the cutover. There is no online key store or revocation API in
this stack, so schedule a short rotation window if clients cannot refresh
immediately. If zero-downtime rotation is required, add a temporary second
`basic_auth` account for the overlap and remove it after cutover. A restart also
resets the in-memory rate and quota windows.

## TLS assumptions

- Public clients use `https://<gateway-hostname>`. Cloudflare terminates public
  TLS at the edge.
- `cloudflared` connects to this Caddy listener over loopback HTTP at
  `http://127.0.0.1:18080`. Caddy intentionally has `auto_https off` and does
  not obtain, install, or serve an origin certificate.
- Do not bind this listener to `0.0.0.0` or publish port `18080`; the loopback
  bind is part of the origin security boundary. The Caddy admin endpoint is also
  loopback-only on `127.0.0.1:2019`.
- The `Strict-Transport-Security` header is emitted for public HTTPS responses.
  It does not make a direct loopback HTTP request secure and must not be used as
  a substitute for the Cloudflare Tunnel.
- Do not change the `cloudflared` service to `https://127.0.0.1:18080` unless
  you separately add origin TLS and trust configuration. The checked-in tunnel
  config uses HTTP for the loopback hop.
- Cloudflare Access is the edge authentication layer. Caddy Basic auth is a
  separate origin authorization layer; neither replaces the other.

## Health checks

The public `/health` route is a static Caddy liveness response:

```bash
curl -fsS http://127.0.0.1:18080/health
```

It returns `200` even when an upstream is down. The per-IP guard still applies;
do not use a high-frequency monitor from the same address as a client without
accounting for the 120/minute budget. Caddy's reverse proxies also perform
active checks:

| Upstream | Health URI | Interval | Timeout |
| --- | --- | --- | --- |
| whisper.cpp | `/health` | 30s | 5s |
| LiteLLM (speech and LLM) | `/health/readiness` | 30s | 5s |

These checks remove an unhealthy upstream from Caddy's pool; they do not change
the liveness response. Check readiness directly before debugging a route:

```bash
curl -fsS http://127.0.0.1:8082/health
curl -fsS http://127.0.0.1:4000/health/readiness
curl -fsS http://127.0.0.1:9931/health
curl -fsS http://127.0.0.1:8000/health
```

For an authenticated public readiness check, use both the Access service token
and the Caddy Basic key:

```bash
curl -fsS \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -u "client-a:$CLIENT_A_KEY" \
  "https://$GATEWAY_HOSTNAME/v1/models"
```

## Validate without deploying

Export the real private hashes and master key, or temporary generated values, in
the current shell, then validate the Caddyfile with the plugin-enabled binary.
Validation does not start Caddy or contact upstreams:

```bash
export CLIENT_A_BCRYPT_HASH='<real bcrypt hash>'
export CLIENT_B_BCRYPT_HASH='<real bcrypt hash>'
export LITELLM_MASTER_KEY='<real master key>'

/tmp/caddy-ratelimit validate \
  --config deploy/gateway/caddy/Caddyfile \
  --adapter caddyfile
```

Also check the module is present:

```bash
/tmp/caddy-ratelimit list-modules | grep '^http.handlers.rate_limit$'
```

A stock Caddy binary will reject the config, so a validation failure containing
`unrecognized directive: rate_limit` means the wrong binary is being used.

## Verify limits locally

Restart Caddy first if you need a clean in-memory window. Then use the real
client key from the password manager:

```bash
read -rsp 'client-a key: ' CLIENT_A_KEY; echo

# /v1/models allows 60 requests per minute for client-a. The 61st request in
# the same sliding window should return 429 with Retry-After.
for i in $(seq 1 61); do
  curl -sS -o /dev/null -w "models-$i %{http_code}\n" \
    -u "client-a:$CLIENT_A_KEY" \
    http://127.0.0.1:18080/v1/models
done
```

The exact request that first returns `429` can be earlier if the window already
contains traffic; that is expected. Verify per-client isolation by repeating
with `client-b` on `/v1/audio/speech`; its bucket is independent of
`client-a`'s.

The pre-auth IP guard is separate. Sending more than 120 requests per minute
from one `CF-Connecting-IP` value, including invalid Basic credentials, should
eventually return `429` before authentication. For a loopback test, send a
distinct `CF-Connecting-IP` header per simulated client; a request with no header
uses the empty key and is suitable only for a local check. Do not use this test
from a shared NAT address without accounting for other traffic.

For the public route, perform the same checks through Cloudflare Access. A
Cloudflare edge rule is still recommended for volumetric attacks that should
never reach the tunnel; the Caddy limits protect the origin after Access.

The deployment runbook covers installation, Access, tunnel provisioning, and
the public acceptance matrix. This directory does not deploy anything.
