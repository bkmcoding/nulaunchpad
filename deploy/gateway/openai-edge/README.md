# OpenAI edge Worker

`https://llm.bkmcoding.com/v1` sits behind Cloudflare Access, which needs a
service token (`CF-Access-Client-Id` / `CF-Access-Client-Secret`) that no stock
OpenAI client can send. Clients can only set a base URL and an API key, so they
are rejected at the edge no matter which key they are given.

This Worker publishes a **second hostname without an Access application** that
accepts a single bearer key, adds the service token, and forwards the key
unchanged. Access still guards `llm.bkmcoding.com`; the Worker holds the service
token as secrets and never forwards a caller-supplied `CF-Access-*` header.

```text
OpenAI client
  |  https://llm-api.bkmcoding.com/v1   Authorization: Bearer sk-...
  v
Worker (this directory)
  |  Authorization: Bearer sk-...                     (unchanged)
  |  CF-Access-Client-Id / CF-Access-Client-Secret    (Worker secrets)
  v
https://llm.bkmcoding.com  ->  Cloudflare Access  ->  cloudflared  ->  LiteLLM
```

The bearer value **is** a LiteLLM key, so there is no second token store: LiteLLM
validates it, applies that key's model allowlist, rate limits and budget, and
returns its own `401` for an unknown or revoked key. Keys minted on the
NuLaunchpad **Access** tab are exactly this kind of key, so they work here
without any extra step.

## Client configuration

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://llm-api.bkmcoding.com/v1",
    api_key="sk-...",          # a LiteLLM key (Access tab or LiteLLM UI)
)

print(client.models.list())
```

```bash
curl -sS https://llm-api.bkmcoding.com/v1/models \
  -H "Authorization: Bearer $LITELLM_KEY"
```

No `CF-Access-*` header: the Worker adds it.

## Model names

After Access, the next `403` comes from LiteLLM's per-key model allowlist, not
from this Worker:

```json
{"error":{"message":"The requested model 'qwen3.8-27b' is not available for this API key...",
          "type":"key_model_access_denied","code":"403"}}
```

A client must send a name the key was minted for — a config alias such as
`local-llm`, or a passthrough id such as `qwen/qwen3.8-27b`, whichever the Access
tab put in the key. A bare LM Studio id (`qwen3.8-27b`) is neither, so it is
refused even with a valid key. `GET /v1/models` with the same key returns the
allowed names, which is the list to configure a client from.

## Tests

`test_worker.py` covers the Worker's behaviour against a mock origin: the caller's
Bearer key forwarded unchanged with the Access token injected, JSON `401`/`404`/`405`
for Worker-owned rejections, an origin redirect or Access HTML page becoming a JSON
`502`, an origin that never answers becoming a JSON `504`, LiteLLM's own JSON errors
passing through byte-for-byte, and a streaming body staying `text/event-stream`.

```bash
npm run test:gateway        # every gateway suite present in this tree
npm run test:gateway:edge   # just this one
```

`test:gateway` runs each of `deploy/gateway/comfyui` and `deploy/gateway/openai-edge`
that exists, prints a line for any it skips, and fails if a suite it ran fails. The
ComfyUI suite ships in the full source tree, so an installed runtime tree like this
one runs only the edge suite.

No Cloudflare account, network access or wrangler is needed: `worker-harness.mjs`
loads `worker.mjs` unmodified and serves its `fetch` handler over loopback for the
duration of the run. The harness patches two Node-only gaps — Node's `fetch` requires
`duplex` when forwarding a stream body, and it needs a bridge from Node's `http` to
the fetch API — so a pass here is a logic check, not a workerd compatibility test.
Deploy-time behaviour is still verified by `deploy.sh` against the live edge.

## Which account owns the route

The Worker and its `llm-api.bkmcoding.com/*` route live in the Cloudflare account
that owns the `bkmcoding.com` zone:

| | |
| --- | --- |
| Account | `ae27c0d0074ef5a23af68a7a48f999e0` |
| Zone | `bkmcoding.com` |
| Worker | `nulaunchpad-openai-edge`, route `llm-api.bkmcoding.com/*` |

**This machine's `wrangler` login is a different account.** It is logged in to
`wab` (`d15b0ba40c224e8a9ed5fc4b81ffcac8`), which cannot see that zone: an
`Authorization: Bearer <that token>` request to
`GET /client/v4/zones?name=bkmcoding.com` returns an empty list, `wrangler whoami`
lists only `wab`, and `wrangler secret list --name nulaunchpad-openai-edge` fails
with `Authentication error [code: 10000]` because wrangler resolves the existing
Worker to `ae27…` and the token has no access to it.

Do not paper over that with `account_id = "d15b…"` in `wrangler.toml` or by
exporting `CLOUDFLARE_ACCOUNT_ID`. That publishes a second Worker into an account
with no zone to route it: the edge keeps serving the old script, the new one is
unreachable, and the deploy reports success while changing nothing.

Deploying from here needs credentials for `ae27c0d0074ef5a23af68a7a48f999e0`,
one of:

- `npx wrangler login` as a user with access to that account, then
  `npx wrangler@4.171.0 deploy` in this directory (the existing secrets persist;
  `deploy.sh` additionally wants the Access token in `EDGE_ENV_FILE`);
- a `CF_API_TOKEN` minted in it — Workers Scripts:Edit and Workers Routes:Edit,
  plus Zone:Read on `bkmcoding.com` — exported for `./deploy.sh`, which passes it
  to wrangler as `CLOUDFLARE_API_TOKEN`.

Confirm both before uploading anything:

```bash
npx wrangler@4.171.0 whoami                             # must name ae27…
npx wrangler@4.171.0 secret list --name nulaunchpad-openai-edge
```

The script deployed there today already serves `GET /api/v0/models` (it answers
with `{ id, type, state }` while the Access-protected origin returns `403`), so a
deploy from a checkout older than that route would remove the loaded-model
inventory and drop clients back to the first id `/v1/models` lists.

## Provision

`deploy.sh` is the only entry point and is safe to re-run:

```bash
cd extensions/nulaunchpad/deploy/gateway/openai-edge
CF_API_TOKEN=... LITELLM_KEY=sk-... ./deploy.sh   # provision, deploy, secrets, smoke test
./deploy.sh --check                               # preflight only, no changes
```

`CF_API_TOKEN` needs Workers Scripts:Edit, Workers Routes:Edit, DNS:Edit and
Zone:Read on the zone, plus Access: Apps and Policies:Edit and Access: Service
Tokens:Edit on the account. Without it only the deploy step runs: create the
record, the service token and the Service Auth policy yourself, then export
`CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`.

`provision.mjs` does the Cloudflare work, idempotently:

1. resolve `GATEWAY_ZONE` and its account
2. ensure a proxied `A` record for `GATEWAY_HOST` (`192.0.2.1`; the Workers route
   intercepts the hostname, so the address is never dialled)
3. find the Access application that owns `GATEWAY_ORIGIN`'s hostname
4. reuse the service token in `EDGE_ENV_FILE` (default `.local/openai-edge.env`,
   mode 0600) or mint `nulaunchpad-openai-edge` and write it there
5. ensure a `non_identity` policy on that application includes the token

`node provision.mjs --check` reports those five steps without changing anything.

Before anything is uploaded, `deploy.sh` checks that the credential in play
reaches the account that owns the zone (see "Which account owns the route"), and
exports `CLOUDFLARE_ACCOUNT_ID` so wrangler cannot resolve a different one — a
wrong-account run fails at preflight instead of publishing a Worker with no
route. `--check` runs that check too and stops before any change.

`deploy.sh` then runs `wrangler deploy`, uploads both secrets, and — when
`LITELLM_KEY` is set — probes `/v1/models` and names the layer that answered. A
new Access service token takes a few seconds to reach the edge, so a `403` is
retried for up to a minute before the run is called failed.

The script pins `wrangler@4.171.0` (override with `WRANGLER=`) because it runs with
`CLOUDFLARE_API_TOKEN` in the environment; a floating `@4` would resolve an
unreviewed release into that context. The Worker waits at most 90 s for the
origin's first byte (`ORIGIN_TIMEOUT_MS`, settable as a Worker var) and then
answers `504`; the timer stops once headers arrive, so long streams are unaffected.

## Health check

```bash
npm run test:llm        # from extensions/nulaunchpad
```

`scripts/llm-check.sh` walks the stack in order — LM Studio model loaded, LiteLLM
readiness, the `local-llm` alias published, edge `/v1/models`, then an edge chat
completion — printing PASS/SKIP per layer and stopping at the first failure with
the remedy. It needs `LITELLM_KEY` (or the open-webui container) and the Access
service token in `.local/openai-edge.env`; layers without credentials are skipped,
not failed.

## Behaviour

| Case | Result |
| --- | --- |
| `GET /v1/models`, `POST /v1/chat/completions`, `POST /v1/embeddings` with a key LiteLLM accepts | Proxied; upstream status and body passed through |
| `GET /api/v0/models` with a key LiteLLM accepts | LM Studio's inventory proxied, reduced to `id`/`type`/`state`; the key is checked against LiteLLM first |
| Missing, non-Bearer, or non-ASCII `Authorization` | `401` `missing_api_key`, upstream not called |
| Unknown, revoked or expired LiteLLM key | LiteLLM's own `401` passed through |
| Access service token missing from the app's policy | Cloudflare Access `403` passed through |
| A path the edge does not publish | `404` `not_found`, upstream not called |
| A published path with the wrong method | `405` `method_not_allowed` with an `allow` header |
| More than `RATE_LIMIT_MAX` requests for one key in a window | `429` `rate_limited` with `retry-after` |
| Origin unreachable | `502` `bad_gateway` |
| Origin accepts the connection but sends no response within the timeout | `504` `gateway_timeout` |
| Origin answers with a redirect | `502` `bad_gateway`; the `location` would point at the Access-protected origin |
| Origin answers an error with a non-JSON body (an Access rejection page) | `502` `gateway_error`, JSON; the caller's key is not blamed and the upstream status is kept in the message |
| `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` unset | `500` `edge_misconfigured` |

Only these endpoints are published. Everything else LiteLLM exposes (key
management, budgets, model maps, spend logs) stays on the panel and the tailnet,
so a leaked client key cannot reach it through the edge:

| Path | Method |
| --- | --- |
| `/v1/models` | `GET` |
| `/v1/chat/completions` | `POST` |
| `/v1/embeddings` | `POST` |
| `/api/v0/models` | `GET` |

The response body is streamed, so SSE completions arrive token by token. Caller
`CF-*`, `X-Forwarded-*`, `Cookie`, `Proxy-Authorization` and `Accept-Encoding`
request headers are dropped, and
`Content-Encoding`/`Content-Length` are removed from the response so Cloudflare
negotiates compression instead of handing a compressed body to a client that did
not ask for it.

## Which model is loaded

`GET /api/v0/models` publishes LM Studio's native inventory, the only place a
load state exists: LiteLLM's `/v1/models` reports ids only, so a client cannot
tell which model the server has in memory and falls back to the first one it
lists. The Worker returns `{ id, type, state }` per model and drops everything
else — publisher, arch, quantization, context length, local file paths.

LiteLLM never serves this path, so nothing would validate the key for it. The
Worker asks LiteLLM `GET /v1/models` once with the caller's own key first:
LiteLLM's `401` becomes this route's `401`, and an Access or origin fault
becomes a `502`, never a claim that the key is wrong.

That check is only worth anything if the origin forwards the caller's key to
LiteLLM on `/v1/models`. A Caddy `header_up Authorization "Bearer …"` on that
path would make every key look valid, and the inventory would then be readable
by any Bearer string.

The origin has to route the path to LM Studio, on the same listener the tunnel
reaches. LM Studio's API takes no credential, so the matcher must not also demand
Caddy's Basic auth:

```caddyfile
@lmstudio path /api/v0/models
handle @lmstudio {
	reverse_proxy 127.0.0.1:1234 {
		header_up -Authorization
		header_up -Cookie
		header_up -CF-Access-Client-Id
		header_up -CF-Access-Client-Secret
		header_up -Cf-Access-Jwt-Assertion
		header_up -CF-Connecting-IP
	}
}
```

```bash
curl -sS https://llm-api.bkmcoding.com/api/v0/models \
  -H "Authorization: Bearer $LITELLM_KEY"
```

```json
{"object":"list","data":[{"id":"local-llm","type":"llm","state":"loaded"}]}
```

A client that defaults to this list's `loaded` entry follows whatever model the
host actually has in memory, instead of whatever id `/v1/models` lists first.

## Reasoning models

`local-llm` (Qwen 3.8 27B on LM Studio's MLX engine) reasons before answering, and
only some controls reach its chat template:

- `reasoning_effort: "none"` works through LiteLLM and this Worker: no
  `reasoning_content` deltas, first content around 1 s. Setting it as a default in
  LiteLLM's `litellm_params` applies to requests that omit it; a request value
  still overrides it.
- `"chat_template_kwargs": {"enable_thinking": false}` and `/no_think` in the
  prompt are both ignored — the model keeps thinking.
- The template's default is `xhigh` effort, so a small `max_tokens` can be spent
  entirely on reasoning and return an empty `content` (measured: 1,162 reasoning
  deltas and no answer at `max_tokens: 1200`). Set `reasoning_effort` to `none` or
  `low`, or budget well above the expected answer length.

## Limits and trade-offs

- The Worker hostname has no Access application by design — the LiteLLM key is
  the only credential. Keep keys long, give each app its own key, and rely on
  LiteLLM's per-key budget and rate limits rather than a shared client identity.
- Only the paths in the table above are reachable; the allowlist lives in `ROUTES`
  in `worker.mjs`, so publishing another endpoint is a code change.
- Rate limiting enforces two ceilings per key, both 60 requests per 60 s:
  Cloudflare's rate limiting binding (`RATE_LIMITER`, `[[ratelimits]]` in
  `wrangler.toml`) and an in-memory window per isolate (`RATE_LIMIT_MAX`,
  `RATE_LIMIT_WINDOW_MS`). The binding keeps counts outside the isolate so they
  survive recycling and are shared within a location, but Cloudflare documents
  them as approximate and eventually consistent: measured here, 70 requests
  against a limit of 60 all passed, and a limit of 3 let six through before
  refusing. The local window is exact and catches that burst, so the effective
  ceiling is the tighter of the two. Neither is global — LiteLLM's per-key
  budgets remain the authoritative limit, and a binding-less deployment falls
  back to the local window alone.
- Each API call is one Worker request; the free plan's 100,000 requests/day applies.
- Rotating the Access service token: delete `EDGE_ENV_FILE`, re-run `./deploy.sh` with
  `CF_API_TOKEN`, and it mints and policy-binds a new token, then uploads the secrets.
- This directory is deployment scaffolding, not extension code: it is excluded
  from `nulaunchpad.pteroext`.

## Keys from the NuLaunchpad Access tab

The **Access** tab mints LiteLLM virtual keys (`llm_api` type) with a model
allowlist, optional expiry and optional budget. Those keys authenticate
**LiteLLM**, so they work:

- here, as this Worker's `api_key`;
- against the origin hostname, together with the Access service token;
- against the LiteLLM base directly (`litellm_base_url`, or the tailnet proxy).

Every one of them still needs *some* way past Cloudflare Access on
`llm.bkmcoding.com` — that is the point of this Worker.

Creating a key needs `litellm_management_key` (a Management-type key owned by a
`proxy_admin` user), which also supplies the model list: LiteLLM's management API
reports every routed name, so the picker offers the config aliases clients ask
for (`local-llm`) alongside any passthrough model ids. Without that setting the
Access tab shows its setup state and creation returns `model_list_unavailable`
rather than minting a key.

## Rollback

```bash
npx wrangler@4.171.0 delete --name nulaunchpad-openai-edge
```

Removing the route and the DNS record restores the previous state exactly; the
origin hostname, its Access application and LiteLLM are never modified by this
Worker.
