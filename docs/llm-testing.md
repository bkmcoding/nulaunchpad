# LiteLLM stack testing sheet

Copy-paste checks for the local LiteLLM → LM Studio stack, its public
Cloudflare endpoint, and the Tailscale origin the Panel uses. Run everything
from the repository root unless a step says otherwise.

Credentials are read from the existing files under
`~/Library/Application Support/NuLaunchpad/llm/`; no key value is written in
this document.

## Values for this machine

| Item | Value |
| --- | --- |
| Local API base | `http://127.0.0.1:4000/v1` |
| Public API base | `https://llm.bkmcoding.com/v1` |
| Panel origin (Tailscale) | `https://bkmacs-macbook-pro.tail6bde1b.ts.net` |
| Model alias | `local-llm` |
| Upstream model | `openai/qwen/qwen3.8-27b` |
| LM Studio upstream | `http://127.0.0.1:1234/v1` |
| Client credentials | `client.env` → `LLM_API_KEY`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` |
| Management credential | `management.env` → `LITELLM_MANAGEMENT_KEY` |
| LiteLLM UI | `http://127.0.0.1:4000/ui` |

`LLM_API_KEY` is the `pterodactyl-openwebui` virtual key, scoped to
`local-llm`. The management key is a Management-type key owned by the
`nulaunchpad-key-manager` proxy_admin user.

## 1. Load the client values

```bash
set -a
. "$HOME/Library/Application Support/NuLaunchpad/llm/client.env"
set +a
```

## 2. Local API

```bash
# Model list
curl -sS -w '\nHTTP %{http_code}\n' \
  http://127.0.0.1:4000/v1/models \
  -H "Authorization: Bearer $LLM_API_KEY"

# Chat completion (the first request may load the model into LM Studio)
curl -sS -w '\nHTTP %{http_code}\n' \
  http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"Say pong"}],"max_tokens":32}'

# Streaming
curl -sS -N \
  http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"Count 1 to 3"}],"max_tokens":24,"stream":true}'
```

A reasoning model can return `finish_reason: "length"` with empty `content`
and the visible text in `reasoning_content`; raise `max_tokens` to see the
answer.

## 3. Public API through Cloudflare Access

Both Access headers are required; the Bearer key alone is not enough.

```bash
curl -sS -w '\nHTTP %{http_code}\n' \
  https://llm.bkmcoding.com/v1/models \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET"

curl -sS -w '\nHTTP %{http_code}\n' \
  https://llm.bkmcoding.com/v1/chat/completions \
  -H "Authorization: Bearer $LLM_API_KEY" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"Say pong"}],"max_tokens":32}'
```

## 4. Alias-to-upstream map

Management key, local:

```bash
set -a
. "$HOME/Library/Application Support/NuLaunchpad/llm/management.env"
set +a

curl -sS -w '\nHTTP %{http_code}\n' \
  http://127.0.0.1:4000/model/info \
  -H "Authorization: Bearer $LITELLM_MANAGEMENT_KEY"
```

Through the public edge (same two Access headers):

```bash
curl -sS -w '\nHTTP %{http_code}\n' \
  https://llm.bkmcoding.com/model/info \
  -H "Authorization: Bearer $LITELLM_MANAGEMENT_KEY" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET"
```

Through the Tailscale origin the Panel uses:

```bash
curl -sS -w '\nHTTP %{http_code}\n' \
  https://bkmacs-macbook-pro.tail6bde1b.ts.net/v1/models \
  -H "Authorization: Bearer $LLM_API_KEY"

curl -sS -w '\nHTTP %{http_code}\n' \
  https://bkmacs-macbook-pro.tail6bde1b.ts.net/model/info \
  -H "Authorization: Bearer $LITELLM_MANAGEMENT_KEY"
```

## 5. Automated check

```bash
set -a
. "$HOME/Library/Application Support/NuLaunchpad/llm/management.env"
set +a

npm run test:llm -- --local       # loopback, includes a chat
npm run test:llm -- --public      # public URL from client.env
npm run test:llm -- --no-chat     # readiness and models only; loads nothing
LLM_CHECK_CHAT_TIMEOUT=600 npm run test:llm   # slow first load of a large model
```

Exit codes: `0` pass, `1` failed check, `2` setup problem.

## 6. Panel extension

The Panel runs on `oracle`; `extensions/` is owned by `www-data`, so the
install needs root.

```bash
npm run package
scp nulaunchpad.pteroext oracle:/tmp/nulaunchpad.pteroext
scp scripts/reinstall-extension.sh oracle:/tmp/reinstall-extension.sh
ssh oracle 'chmod 644 /tmp/nulaunchpad.pteroext /tmp/reinstall-extension.sh'

ssh oracle 'sudo -u www-data bash /tmp/reinstall-extension.sh /tmp/nulaunchpad.pteroext'

# Confirm the installed build has the map reader, the inventory, and its route
ssh oracle 'grep -c "function modelMap" /var/www/pterodactyl/extensions/nulaunchpad/src/Services/LiteLlm/LiteLlmKeyService.php'
ssh oracle 'grep -c "class LmStudioModelService" /var/www/pterodactyl/extensions/nulaunchpad/src/Services/LiteLlm/LmStudioModelService.php'
ssh oracle 'grep -c "lmstudio-models" /var/www/pterodactyl/extensions/nulaunchpad/routes/admin.php'
ssh oracle 'grep -c "agent_lmstudio_service_id" /var/www/pterodactyl/extensions/nulaunchpad/src/NuLaunchpadProvider.php'
```

Then hard-refresh the Panel and open **Admin → Launchpad services → LiteLLM →
Gateway**, then **Models**. The expected map row is `local-llm → openai/qwen/qwen3.8-27b`, and
**LM Studio models** lists every downloaded model with `Loaded` or
`Not loaded`, and **Routing coverage** separates downloaded-and-routed models
from downloaded models with no LiteLLM route and routes whose upstream model is
not downloaded. Unrouted embedding models are excluded from the gap count and
noted separately, since they are often used directly by local apps. Routes to
other providers, such as TTS or cloud models, are informational rather than
missing local files. The section reads through the signed host agent when
`agent_lmstudio_service_id` is set; the agent service must list the `models`
action and advertise `inventory.http` in `GET /v1/host`. A models-only inventory
service needs no health block and should use a distinct ID such as
`lmstudio-inventory`. If the setting or capability is missing, the section
shows the agent or URL configuration message.

## 7. Key lifecycle (optional)

Creates, uses, and revokes one temporary scoped key. The proxy-admin user ID
is the one already in LiteLLM.

```bash
set -a
. "$HOME/Library/Application Support/NuLaunchpad/llm/client.env"
. "$HOME/Library/Application Support/NuLaunchpad/llm/management.env"
set +a

B=http://127.0.0.1:4000
ALIAS="nulaunchpad-9999-smoke-$(openssl rand -hex 8)"

curl -sS -o /tmp/nlp-key.json -w 'generate HTTP %{http_code}\n' \
  "$B/key/generate" \
  -H "Authorization: Bearer $LITELLM_MANAGEMENT_KEY" \
  -H 'Content-Type: application/json' \
  -d "{\"key_alias\":\"$ALIAS\",\"key_type\":\"llm_api\",\"models\":[\"local-llm\"],\"metadata\":{\"managed_by\":\"nulaunchpad\",\"service_id\":9999}}"

NEWKEY=$(python3 -c "import json;print(json.load(open('/tmp/nlp-key.json')).get('key',''))")

curl -sS -o /dev/null -w 'chat with new key HTTP %{http_code}\n' \
  "$B/v1/chat/completions" \
  -H "Authorization: Bearer $NEWKEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"Reply pong"}],"max_tokens":8}'

curl -sS -o /dev/null -w 'key/list with llm key HTTP %{http_code} (expect 403)\n' \
  "$B/key/list?size=1" -H "Authorization: Bearer $NEWKEY"

curl -sS -o /dev/null -w 'delete HTTP %{http_code}\n' \
  "$B/key/delete" \
  -H "Authorization: Bearer $LITELLM_MANAGEMENT_KEY" \
  -H 'Content-Type: application/json' \
  -d "{\"key_aliases\":[\"$ALIAS\"]}"

curl -sS -o /dev/null -w 'chat after revoke HTTP %{http_code} (expect 401)\n' \
  "$B/v1/chat/completions" \
  -H "Authorization: Bearer $NEWKEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"hi"}],"max_tokens":1}'

rm -f /tmp/nlp-key.json
```

## 8. Expected error responses

| Request | Expected |
| --- | --- |
| `/v1/models`, no key | `401` |
| `/v1/models`, invalid key | `401` |
| `/v1/models`, management key | `403` (management keys cannot call LLM routes) |
| `/model/info`, no key or invalid key | `401` |
| `/model/info`, scoped `llm_api` key | `200`, filtered to that key's models |
| Chat with an alias outside a scoped key's allowlist | `403 key_model_access_denied` |
| Chat with an unknown alias and an unscoped/master key | `400 model_not_found` |
| Malformed JSON | `400` |
| Missing or empty `messages` | `400` |
| Public URL without Access headers | `403` with `cf-access-domain` |

## 9. Troubleshooting

| Symptom | Likely cause | Check |
| --- | --- | --- |
| `403` with `cf-access-domain` header | Missing or wrong Access service token | Token pair in `client.env`; Access policy includes the service token |
| `401` from LiteLLM | Missing, revoked, or expired virtual key | `GET /v1/models` with the key; key list in the UI |
| `403 key_model_access_denied` | Alias is outside the key's model allowlist | The key's `models` list; `/v1/models` with that key |
| `400 model_not_found` | Alias is not in `model_list` (unscoped or master key) | `/v1/models` and `/model/info` |
| `500` or upstream error on chat | LM Studio down or model id mismatch | `curl 127.0.0.1:1234/v1/models`, `lms ls --json` |
| First request very slow | JIT loading a large model | `lms ps`, LM Studio server log |
| `429` | Virtual-key budget or rate limit | Key spend in the UI |
| Chat works locally, `403` publicly | Access layer, not LiteLLM | Re-run with `--local` to isolate |
| Panel Gateway tab shows no map | Old extension build, or management key missing/rejected | Step 6; `/model/info` with the stored key |

## 10. Housekeeping

```bash
lms ps --json          # what is loaded
lms unload --all       # return to an idle stack
```

- `client.env`, `management.env`, `litellm.env`, and the LiteLLM database are
  the trust boundary. Do not commit or paste them.
- `management.env` is mode `600` and holds the `nulaunchpad-local-check-…`
  Management key; revoke that alias in the LiteLLM UI if it is no longer
  needed.
- The Panel uses its own stored Management key; these files are only for
  command-line testing.

## Baseline results (19 Nov 2026)

| Check | Result |
| --- | --- |
| `npm run test:llm -- --local` | pass; map + chat, JIT load |
| `npm run test:llm -- --public` | pass; map through Access |
| Streaming | `200`, 22 `data:` chunks, `[DONE]` |
| Three concurrent chats | `200 / 200 / 200` |
| Latency, 5 samples | `/v1/models` 17.9 ms, `/model/info` 19.9 ms |
| Real `/model/info` payload through `modelMap()` | one alias, no `api_base` |
