# Gateway Verification Plan

**Purpose:** prove the public gateway fails closed and that each layer reports
the right status for the failure it owns. This is a test plan, not a deployment
procedure.

**Scope:** the public hostnames:

- `gateway.example.com` — LiteLLM chat/TTS, whisper.cpp transcription
- `comfy.example.com` — isolated ComfyUI, queue guard, WebSocket, and images

Do not use a production generation queue for the destructive tests. Run them in
a maintenance window, record the result for every row, and restore services
before leaving the window.

## 1. Preconditions

- Both hostnames resolve through Cloudflare to the tunnel.
- The gateway Access application has `client-a` and `client-b` service tokens.
- The ComfyUI Access application has its own `comfyui` service token.
- Caddy gateway, LiteLLM, whisper.cpp, TTS, ComfyUI, the queue guard, and the ComfyUI Caddy listener are running.
- You have the plaintext `client-a`, `client-b`, and `comfyui` Caddy Basic keys.
- You can read the Caddy, LiteLLM, cloudflared, and Cloudflare Access logs.
- The Caddy gateway is built with `http.handlers.rate_limit`; verify with
  `caddy list-modules | grep '^http.handlers.rate_limit$'` before testing.

Set these in the test shell. Values are placeholders; do not paste real secrets
into a ticket or chat.

```bash
export GATEWAY_HOSTNAME='gateway.example.com'
export COMFY_HOSTNAME='comfy.example.com'

export GW_CF_ID='<client-a Access client_id>'
export GW_CF_SECRET='<client-a Access client_secret>'
export CLIENT_A_KEY='<client-a Caddy Basic key>'
export CLIENT_B_KEY='<client-b Caddy Basic key>'

export COMFY_CF_ID='<comfyui Access client_id>'
export COMFY_CF_SECRET='<comfyui Access client_secret>'
export COMFYUI_KEY='<comfyui Caddy Basic key>'

export GW_URL="https://$GATEWAY_HOSTNAME"
export COMFY_URL="https://$COMFY_HOSTNAME"
export GATEWAY_HOME="$HOME/Library/Application Support/NuLaunchpad/gateway"
export EVIDENCE='/tmp/gateway-verify'

mkdir -p "$EVIDENCE"
```

Use these headers for gateway requests:

```bash
GW_ACCESS=(
  -H "CF-Access-Client-Id: $GW_CF_ID"
  -H "CF-Access-Client-Secret: $GW_CF_SECRET"
)
COMFY_ACCESS=(
  -H "CF-Access-Client-Id: $COMFY_CF_ID"
  -H "CF-Access-Client-Secret: $COMFY_CF_SECRET"
)
```

Commands that assert a body or header save them under `$EVIDENCE`; status-only
probes intentionally write to `/dev/null`. A status code alone is not evidence:
retain the response headers, response body where relevant, and the matching
origin log line.

Checked-in sources for the expected behavior:

- [gateway Caddyfile](../deploy/gateway/caddy/Caddyfile)
- [ComfyUI Caddyfile](../deploy/gateway/comfyui/Caddyfile)
- [queue guard](../deploy/gateway/comfyui/queue_guard.py)
- [Caddy build, limits, and health checks](../deploy/gateway/caddy/README.md)
- [deployment runbook](gateway-deployment.md)
- [WebSocket rewrite test](../deploy/gateway/comfyui/test_ws_rewrite.py)
- [queue-guard concurrency test](../deploy/gateway/comfyui/test_queue_guard.py)

## 2. Baseline

| ID | Test | Expected | Evidence |
| --- | --- | --- | --- |
| GW-00a | Gateway with Access and Basic | `200` from `/v1/models` | headers, body, Caddy `user_id=client-a` |
| GW-00b | ComfyUI with Access and Basic | `200` from `/system_stats` | headers, body, Caddy `user_id=comfyui` |
| GW-00c | Caddy/socket listeners | `127.0.0.1:18080`, `127.0.0.1:18081`, and Caddy admin `127.0.0.1:2019`; no TCP `8188` or `8189` | `lsof` output, socket modes |
| GW-00d | Caddy liveness | `200` from `/health`; does not prove upstream readiness | headers, body |
| GW-00e | Gateway transcription with Access and Basic | `200` with JSON/text from whisper.cpp | headers, body, Caddy `user_id=client-a` |

Create a short silent WAV for the positive transcription check:

```bash
python3 - <<'PY'
import wave
with wave.open('/tmp/sample.wav', 'wb') as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(16000)
    w.writeframes(b'\x00\x00' * 16000)
PY
```

```bash
curl -sS -D "$EVIDENCE/GW-00a.headers" -o "$EVIDENCE/GW-00a.body" \
  -w 'GW-00a %{http_code}\n' \
  "${GW_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
  "$GW_URL/v1/models"

curl -sS -D "$EVIDENCE/GW-00b.headers" -o "$EVIDENCE/GW-00b.body" \
  -w 'GW-00b %{http_code}\n' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  "$COMFY_URL/system_stats"

lsof -nP -iTCP:18080 -sTCP:LISTEN
lsof -nP -iTCP:18081 -sTCP:LISTEN
lsof -nP -iTCP:2019 -sTCP:LISTEN   # Caddy admin; loopback only
lsof -nP -iTCP:8189 -sTCP:LISTEN  # must be empty
lsof -nP -iTCP:8188 -sTCP:LISTEN  # must be empty
ls -l /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock \
  /Users/Shared/nulaunchpad/comfyui/run/queue-guard.sock
# Both: srw------- comfyui comfyui

curl -sS -D "$EVIDENCE/GW-00d.headers" -o "$EVIDENCE/GW-00d.body" \
  -w 'GW-00d %{http_code}\n' \
  http://127.0.0.1:18080/health
# 200 and body "ok"; this is liveness only.

curl -sS -D "$EVIDENCE/GW-00e.headers" -o "$EVIDENCE/GW-00e.body" \
  -w 'GW-00e %{http_code}\n' \
  "${GW_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
  -F file=@/tmp/sample.wav -F model=local-whisper \
  -F response_format=json \
  "$GW_URL/v1/audio/transcriptions"
# 200 with JSON from whisper.cpp; a silent sample may produce empty text.
```

## 3. Access and credential failures

### GW-01 — No credentials

```bash
curl -sS -D "$EVIDENCE/GW-01.headers" -o "$EVIDENCE/GW-01.body" \
  -w 'GW-01 %{http_code}\n' \
  "$GW_URL/v1/models"
```

**Pass:** `302` with a Cloudflare Access login `Location`, or `403` from
Cloudflare Access. It must not be `200`. The Caddy access log must have no new
`/v1/models` request with a `user_id`.

**Fail:** `200`, a LiteLLM response, or a new Caddy `user_id=client-a`/empty
origin request.

### GW-02 — Wrong Access service token

Use the correct client ID with a deliberately wrong secret:

```bash
curl -sS -D "$EVIDENCE/GW-02.headers" -o "$EVIDENCE/GW-02.body" \
  -w 'GW-02 %{http_code}\n' \
  -H "CF-Access-Client-Id: $GW_CF_ID" \
  -H 'CF-Access-Client-Secret: not-the-secret' \
  "$GW_URL/v1/models"
```

**Pass:** `403` from Cloudflare Access. No Caddy request/log line. A redirect to
the Access login page is not a pass for an API service-token test; record it as
an Access configuration issue.

Also test token scope:

```bash
# The gateway client token must not open the ComfyUI application.
curl -sS -o /dev/null -w 'GW-02b %{http_code}\n' \
  -H "CF-Access-Client-Id: $GW_CF_ID" \
  -H "CF-Access-Client-Secret: $GW_CF_SECRET" \
  "$COMFY_URL/system_stats"
```

**Pass:** `403` (the ComfyUI Access application only permits `comfyui` and
humans). The Caddy log must not show a ComfyUI request.

### GW-03 — Wrong client credentials

The public gateway requires HTTP Basic and injects the LiteLLM master key
upstream. A client-supplied Bearer key never reaches LiteLLM.

```bash
# 3a. Wrong Basic key.
curl -sS -D "$EVIDENCE/GW-03a.headers" -o "$EVIDENCE/GW-03a.body" \
  -w 'GW-03a %{http_code}\n' \
  "${GW_ACCESS[@]}" -u "client-a:wrong-key" \
  "$GW_URL/v1/models"

# 3b. A Bearer key is not Basic auth, even with valid Access.
curl -sS -D "$EVIDENCE/GW-03b.headers" -o "$EVIDENCE/GW-03b.body" \
  -w 'GW-03b %{http_code}\n' \
  "${GW_ACCESS[@]}" \
  -H 'Authorization: Bearer sk-wrong-liteLLM-key' \
  "$GW_URL/v1/models"
```

**Pass:** both return `401` from Caddy, and neither reaches LiteLLM. A wrong
LiteLLM key cannot be exercised through the public route without changing
Caddy's injected environment; `GW-00a` already proves the injected key works.
Do not stop Caddy or alter `gateway.env` for this plan.

## 4. Stopped upstreams

Capture the PID from the listening socket, stop only that process, confirm the
port is closed, run the test, then restart using the documented command. If the
upstream is supervised, stop its supervisor first; otherwise it may restart
before the request is sent. Do not stop Caddy for these tests.

### GW-04 — LiteLLM stopped

```bash
LITELLM_PID=$(lsof -tiTCP:4000 -sTCP:LISTEN)
kill "$LITELLM_PID"
sleep 1
lsof -nP -iTCP:4000 -sTCP:LISTEN
# Expected: no listener

curl -sS -D "$EVIDENCE/GW-04.headers" -o "$EVIDENCE/GW-04.body" \
  -w 'GW-04 %{http_code}\n' \
  "${GW_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
  "$GW_URL/v1/models"
```

**Pass:** Caddy returns `502` while the loopback connection is refused, or
`503` once its 30-second active health check has removed the only LiteLLM
upstream (`no upstreams available`). Both are Caddy-owned failures; record which
one occurred. The response must not be a LiteLLM model list, and LiteLLM must
have no new request. Restart LiteLLM from the runbook before continuing.

### GW-05 — whisper.cpp stopped

```bash
WHISPER_PID=$(lsof -tiTCP:8082 -sTCP:LISTEN)
kill "$WHISPER_PID"
sleep 1

curl -sS -D "$EVIDENCE/GW-05.headers" -o "$EVIDENCE/GW-05.body" \
  -w 'GW-05 %{http_code}\n' \
  "${GW_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
  -F file=@/tmp/sample.wav -F model=local-whisper \
  "$GW_URL/v1/audio/transcriptions"
```

**Pass:** Caddy returns `502` on the refused connection, or `503` after the
active health check removes whisper.cpp from the pool; no whisper.cpp
request/log. Restart whisper.cpp from its host service configuration.

### GW-06 — ComfyUI stopped

```bash
sudo launchctl bootout system/com.nulaunchpad.comfyui
sleep 1

curl -sS -o /dev/null -w 'GW-06a %{http_code}\n' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  "$COMFY_URL/system_stats"

curl -sS -D "$EVIDENCE/GW-06b.headers" -o "$EVIDENCE/GW-06b.body" \
  -w 'GW-06b %{http_code}\n' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"prompt":{"1":{"class_type":"LoadImage","inputs":{"image":"missing.png"}},"2":{"class_type":"SaveImage","inputs":{"images":["1",0],"filename_prefix":"gw-06"}}}}' \
  "$COMFY_URL/prompt"
```

**Pass:**

- `GW-06a` is `502` from Caddy (ComfyUI connection refused).
- `GW-06b` is `503` from the queue guard, not `429`, with `Retry-After: 5`:
  the guard cannot read `/queue`, so it fails closed.
- Caddy logs identify the right upstream/guard; the queue guard log shows the
  `/queue` failure.
- No ComfyUI request is logged.

Restore ComfyUI before continuing:

```bash
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui.plist
```

Confirm `/system_stats` returns `200` before running the next test.

## 5. Oversized requests

Create sparse files so the test does not consume real disk space:

```bash
mkfile -n 33m "$EVIDENCE/oversize-33.bin"   # ComfyUI upload cap is 32 MB
mkfile -n 5m  "$EVIDENCE/oversize-5.bin"    # prompt cap is 4 MB
mkfile -n 101m "$EVIDENCE/oversize-101.bin" # transcription cap is 100 MB
```

On Linux, use `truncate -s 33M`, `truncate -s 5M`, and `truncate -s 101M`
instead.

### GW-07 — Oversized ComfyUI upload

```bash
curl -sS -D "$EVIDENCE/GW-07.headers" -o "$EVIDENCE/GW-07.body" \
  -w 'GW-07 %{http_code}\n' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  -H 'Content-Type: application/octet-stream' \
  --data-binary "@$EVIDENCE/oversize-33.bin" \
  "$COMFY_URL/upload/image"
```

**Pass:** `413`, no ComfyUI upload log. Caddy's access log shows `413` and
`bytes_read` should be zero or only the rejected request overhead. If Cloudflare
returns `413` before Caddy, record `cf-ray` and `server: cloudflare`; that is
still a pass for the public limit, but it does not prove the Caddy cap. To prove
the Caddy cap specifically, rerun the same request against Caddy on loopback
with `Host: comfy.example.com` and the ComfyUI Basic key.

### GW-08 — Oversized prompt JSON

```bash
curl -sS -D "$EVIDENCE/GW-08.headers" -o "$EVIDENCE/GW-08.body" \
  -w 'GW-08 %{http_code}\n' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  -H 'Content-Type: application/octet-stream' \
  --data-binary "@$EVIDENCE/oversize-5.bin" \
  "$COMFY_URL/prompt"
```

**Pass:** `413` before the queue guard or ComfyUI. The queue guard log must not
show a `/queue` check for this request.

### GW-09 — Oversized transcription upload

```bash
curl -sS -D "$EVIDENCE/GW-09.headers" -o "$EVIDENCE/GW-09.body" \
  -w 'GW-09 %{http_code}\n' \
  "${GW_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
  -H 'Content-Type: multipart/form-data' \
  --data-binary "@$EVIDENCE/oversize-101.bin" \
  "$GW_URL/v1/audio/transcriptions"
```

**Pass:** `413` from Cloudflare or Caddy. The Caddy access log must not show a
whisper.cpp request. Because the public edge may reject at 100 MB, also test the
Caddy 100 MB cap directly on loopback if exact origin behavior is required.

### GW-10 — Unknown gateway path

```bash
curl -sS -D "$EVIDENCE/GW-10.headers" -o "$EVIDENCE/GW-10.body" \
  -w 'GW-10 %{http_code}\n' \
  "${GW_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
  "$GW_URL/not-a-route"
```

**Pass:** `404` from Caddy; no LiteLLM or whisper.cpp request. Caddy's unmatched
route is a response, not a proxy fallback.

## 6. Rate limiting and abuse controls

The checked-in Caddy gateway applies in-memory origin limits. Restart Caddy
before GW-11a only if you need a clean minute window; ordinary traffic can
consume the same buckets.

| ID | Test | Expected | Evidence |
| --- | --- | --- | --- |
| GW-11a | 61 `client-a` requests to `/v1/models` in one rolling minute | first 60 `200`; 61st `429` with `Retry-After` | statuses, `Retry-After`, Caddy `zone=llm_client` |
| GW-11b | 31 `client-b` speech requests, then one `client-a` speech request | first 30 `client-b` `200`; 31st `429`; `client-a` `200` | statuses, `Retry-After`, Caddy `user_id` |
| GW-11c | 121 unauthenticated loopback requests with a dedicated `CF-Connecting-IP` | `401` until the IP budget is exhausted, then `429` | statuses, Caddy `zone=auth_ip` |

### GW-11a — Per-client minute limit

This endpoint is cheap and does not consume a transcription or TTS generation:

```bash
for i in $(seq 1 61); do
  curl -sS -o /dev/null -D "$EVIDENCE/GW-11a-$i.headers" \
    -w "GW-11a-$i %{http_code}\n" \
    "${GW_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
    "$GW_URL/v1/models"
done
```

**Pass:** the first 60 successful requests return `200`; the next request in the
same minute returns `429`, includes `Retry-After`, and Caddy logs
`rate limit exceeded` for `zone=llm_client`. The exact first `429` can be
earlier if the window already had traffic; record the sequence rather than
assuming the count.

### GW-11b — Speech bucket and client isolation

Exercise `client-b`'s speech bucket, then prove `client-a`'s speech bucket is
independent. Keep the input tiny:

```bash
for i in $(seq 1 31); do
  curl -sS -o /dev/null -D "$EVIDENCE/GW-11b-client-b-$i.headers" \
    -w "GW-11b-client-b-$i %{http_code}\n" \
    "${GW_ACCESS[@]}" -u "client-b:$CLIENT_B_KEY" \
    -H 'Content-Type: application/json' \
    -d '{"model":"local-tts","input":"x","voice":"alloy"}' \
    "$GW_URL/v1/audio/speech"
done

curl -sS -D "$EVIDENCE/GW-11b-client-a.headers" \
  -o "$EVIDENCE/GW-11b-client-a.wav" \
  -w 'GW-11b-client-a %{http_code}\n' \
  "${GW_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"local-tts","input":"x","voice":"alloy"}' \
  "$GW_URL/v1/audio/speech"
```

**Pass:** the first 30 `client-b` requests return `200`; the 31st returns `429`
with `Retry-After`; `client-a` still returns `200` because its speech bucket is
separate. A `401`/`403` is an authentication or client-selection failure. The
top-level IP guard is 120/minute, so GW-11a plus this test fits only if the
window is clean; restart Caddy or use a fresh window if normal traffic has
already consumed it.

### GW-11c — Pre-auth IP guard (origin-only)

The public tunnel supplies `CF-Connecting-IP`; a client cannot choose it through
Cloudflare. Test this guard on the loopback listener, where Caddy trusts
`127.0.0.1` as the proxy. This is an origin-layer check, not public-route
acceptance.

```bash
GW_ORIGIN='http://127.0.0.1:18080'
TEST_CLIENT_IP='198.51.100.77'
for i in $(seq 1 121); do
  curl -sS -o /dev/null -D "$EVIDENCE/GW-11c-$i.headers" \
    -H "CF-Connecting-IP: $TEST_CLIENT_IP" \
    -w "GW-11c-$i %{http_code}\n" \
    "$GW_ORIGIN/v1/models"
done
```

**Pass:** unauthenticated requests return `401` until the IP budget is
exhausted, then `429` from Caddy with `zone=auth_ip` in the log. The request
must not reach LiteLLM after the limit is hit. The dedicated header keeps this
separate from other loopback checks.

## 7. ComfyUI public WebSocket and image retrieval

These tests must use the public hostname, not the ComfyUI Unix socket or
`127.0.0.1:18081`. A local account that can open the socket bypasses both Caddy
and Access; do not use it for public-route acceptance.

### GW-12 — WebSocket upgrade through Cloudflare Access and Caddy

First prove the upgrade with curl:

```bash
curl -i --http1.1 --max-time 10 \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  -H 'Connection: Upgrade' \
  -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  "$COMFY_URL/ws?clientId=gateway-verify"
```

**Pass:** `HTTP/1.1 101 Switching Protocols`, with `Upgrade: websocket` and a
`Sec-WebSocket-Accept` header. The Caddy log shows `status:101` for
`comfy.example.com/ws`.

The `/comfy/ws` compatibility alias is covered locally by
[test_ws_rewrite.py](../deploy/gateway/comfyui/test_ws_rewrite.py); that test
proves Caddy rewrites the path to `/ws`, preserves the query string, and forwards
frames. It is not a substitute for the public WebSocket check.

A `101` proves the public upgrade path. Event delivery is a separate application
check; if it is required, connect a real ComfyUI client with the same Access and
Basic headers. Do not add a client dependency to the proxy acceptance gate.

### GW-13 — Upload an image and retrieve it through `/view`

Create a real 1x1 PNG:

```bash
python3 - <<'PY'
import base64
from pathlib import Path
Path("/tmp/comfy-verify.png").write_bytes(base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
))
PY
```

Upload it through the public route:

```bash
UPLOAD_STATUS=$(curl -sS -D "$EVIDENCE/GW-13-upload.headers" \
  -o "$EVIDENCE/GW-13-upload.json" \
  -w '%{http_code}' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  -F 'image=@/tmp/comfy-verify.png;type=image/png' \
  "$COMFY_URL/upload/image")
if [ "$UPLOAD_STATUS" -ne 200 ]; then
  echo "GW-13 upload failed: HTTP $UPLOAD_STATUS" >&2
  exit 1
fi
```

Extract the returned name and retrieve it. The upload response `name` is not
necessarily the local filename: ComfyUI may rename it to avoid a collision.
The `subfolder` may also be non-empty when the upload endpoint is configured
with one. Use both fields for the image path.

```bash
NAME=$(jq -r '.name // ""' "$EVIDENCE/GW-13-upload.json")
SUBFOLDER=$(jq -r '.subfolder // ""' "$EVIDENCE/GW-13-upload.json")
TYPE=$(jq -r '.type // "input"' "$EVIDENCE/GW-13-upload.json")
if [ -z "$NAME" ] || [ "$NAME" = "null" ]; then
  echo "GW-13 upload response has no usable name" >&2
  exit 1
fi

VIEW_STATUS=$(curl -sS -G -D "$EVIDENCE/GW-13-view.headers" \
  -o "$EVIDENCE/GW-13-view.png" \
  -w '%{http_code}' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  --data-urlencode "filename=$NAME" \
  --data-urlencode "subfolder=$SUBFOLDER" \
  --data-urlencode "type=$TYPE" \
  "$COMFY_URL/view")
if [ "$VIEW_STATUS" -ne 200 ]; then
  echo "GW-13 /view failed: HTTP $VIEW_STATUS" >&2
  exit 1
fi
echo "GW-13-view $VIEW_STATUS $NAME"

file "$EVIDENCE/GW-13-view.png"
xxd -p -l 8 "$EVIDENCE/GW-13-view.png"
# Expected: 89504e470d0a1a0a
```

**Pass:** upload is `200` with `name`/`type`; `/view` is `200`,
`Content-Type: image/png`, and the downloaded file starts with the PNG signature.
The file should match the uploaded bytes; confirm with
`cmp /tmp/comfy-verify.png "$EVIDENCE/GW-13-view.png"`.

### GW-14 — Generate and retrieve an output image

This uses a model-free `LoadImage → SaveImage` graph. It is the smallest useful
output-retrieval test and also exercises the queue guard. It reuses `NAME` and
`SUBFOLDER` from `GW-13`; do not assume the uploaded file kept its local name.

```bash
if [ -z "${NAME:-}" ] || [ "$NAME" = "null" ]; then
  echo 'GW-14 requires the name returned by GW-13 /upload/image' >&2
  exit 1
fi

IMAGE_REF="$NAME"
if [ -n "${SUBFOLDER:-}" ]; then
  IMAGE_REF="$SUBFOLDER/$NAME"
fi

jq -n --arg image "$IMAGE_REF" '
{
  "prompt": {
    "1": {
      "class_type": "LoadImage",
      "inputs": { "image": $image }
    },
    "2": {
      "class_type": "SaveImage",
      "inputs": {
        "images": ["1", 0],
        "filename_prefix": "gateway-verify"
      }
    }
  },
  "client_id": "gateway-verify"
}' > "$EVIDENCE/GW-14-prompt-request.json"

PROMPT_STATUS=$(curl -sS -D "$EVIDENCE/GW-14-prompt.headers" \
  -o "$EVIDENCE/GW-14-prompt.json" \
  -w '%{http_code}' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary @"$EVIDENCE/GW-14-prompt-request.json" \
  "$COMFY_URL/prompt")
if [ "$PROMPT_STATUS" -ne 200 ]; then
  echo "GW-14 prompt failed: HTTP $PROMPT_STATUS" >&2
  exit 1
fi

PROMPT_ID=$(jq -r '.prompt_id // ""' "$EVIDENCE/GW-14-prompt.json")
if [ -z "$PROMPT_ID" ] || [ "$PROMPT_ID" = "null" ]; then
  echo 'GW-14 prompt response has no prompt_id' >&2
  exit 1
fi
echo "prompt_id=$PROMPT_ID image=$IMAGE_REF"
```

Poll until the prompt completes. Do not retrieve an output until the history
record is complete and contains a filename:

```bash
COMPLETED=false
for i in $(seq 1 30); do
  curl -sS "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
    "$COMFY_URL/history/$PROMPT_ID" > "$EVIDENCE/GW-14-history.json"
  COMPLETED=$(jq -r --arg id "$PROMPT_ID" \
    '.[$id].status.completed // false' "$EVIDENCE/GW-14-history.json")
  if [ "$COMPLETED" = "true" ]; then
    break
  fi
  sleep 1
done
if [ "$COMPLETED" != "true" ]; then
  echo "GW-14 prompt $PROMPT_ID did not complete" >&2
  exit 1
fi

FILENAME=$(jq -r --arg id "$PROMPT_ID" \
  '.[$id].outputs["2"].images[0].filename // ""' \
  "$EVIDENCE/GW-14-history.json")
OUTPUT_SUBFOLDER=$(jq -r --arg id "$PROMPT_ID" \
  '.[$id].outputs["2"].images[0].subfolder // ""' \
  "$EVIDENCE/GW-14-history.json")
OUTPUT_TYPE=$(jq -r --arg id "$PROMPT_ID" \
  '.[$id].outputs["2"].images[0].type // "output"' \
  "$EVIDENCE/GW-14-history.json")
if [ -z "$FILENAME" ] || [ "$FILENAME" = "null" ]; then
  echo "GW-14 history has no output filename for $PROMPT_ID" >&2
  exit 1
fi

OUTPUT_REF="$FILENAME"
if [ -n "$OUTPUT_SUBFOLDER" ]; then
  OUTPUT_REF="$OUTPUT_SUBFOLDER/$FILENAME"
fi
echo "output=$OUTPUT_REF"
```

Retrieve the output using those history fields:

```bash
VIEW_STATUS=$(curl -sS -G -D "$EVIDENCE/GW-14-view.headers" \
  -o "$EVIDENCE/GW-14-output.png" \
  -w '%{http_code}' \
  "${COMFY_ACCESS[@]}" -u "comfyui:$COMFYUI_KEY" \
  --data-urlencode "filename=$FILENAME" \
  --data-urlencode "subfolder=$OUTPUT_SUBFOLDER" \
  --data-urlencode "type=$OUTPUT_TYPE" \
  "$COMFY_URL/view")
if [ "$VIEW_STATUS" -ne 200 ]; then
  echo "GW-14 /view failed: HTTP $VIEW_STATUS" >&2
  exit 1
fi
echo "GW-14-view $VIEW_STATUS $FILENAME"

file "$EVIDENCE/GW-14-output.png"
xxd -p -l 8 "$EVIDENCE/GW-14-output.png"
```

**Pass:** the upload is `200` and has a non-empty `name` (the upload identifier;
ComfyUI has no separate upload ID); the prompt is `200` with a non-empty
`prompt_id`; `LoadImage` uses the returned `subfolder/name` path; history reaches
`status.completed=true`; the output record contains a `filename`; `/view` returns
`200`, `Content-Type: image/png`, and a PNG signature. The output should have
the same 1x1 dimensions as the input. Byte-for-byte equality is not required
here: SaveImage re-encodes the loaded tensor, so compare pixels or dimensions
rather than file hashes.

If the graph is rejected by your ComfyUI version, use a known existing output
from the UI or a minimal workflow appropriate to that version; do not treat a
missing output test as a pass.

## 8. Negative checks for the ComfyUI public route

| ID | Request | Expected |
| --- | --- | --- |
| GW-15a | `/system_stats` with no Access | `302`/`403` from Access |
| GW-15b | `/system_stats` with wrong Access secret | `403` from Access |
| GW-15c | `/view` with Access but no Basic | `401` from Caddy |
| GW-15d | `/view` with `client-a` Basic | `401` from Caddy |
| GW-15e | `/ws` with Access but no Basic | `401` from Caddy |

Runnable checks:

```bash
# 15a: no Access credentials.
curl -sS -o /dev/null -w 'GW-15a %{http_code}\n' \
  "$COMFY_URL/system_stats"

# 15b: correct ComfyUI client ID, wrong secret.
curl -sS -o /dev/null -w 'GW-15b %{http_code}\n' \
  -H "CF-Access-Client-Id: $COMFY_CF_ID" \
  -H 'CF-Access-Client-Secret: wrong-secret' \
  "$COMFY_URL/system_stats"

# 15c: Access only, no Caddy Basic key.
curl -sS -o /dev/null -w 'GW-15c %{http_code}\n' \
  "${COMFY_ACCESS[@]}" \
  "$COMFY_URL/view?filename=missing.png&type=output"

# 15d: gateway Basic key on the ComfyUI host.
curl -sS -o /dev/null -w 'GW-15d %{http_code}\n' \
  "${COMFY_ACCESS[@]}" -u "client-a:$CLIENT_A_KEY" \
  "$COMFY_URL/view?filename=missing.png&type=output"

# 15e: Access only, no Caddy Basic key on the WebSocket path.
curl -sS -o /dev/null -w 'GW-15e %{http_code}\n' \
  "${COMFY_ACCESS[@]}" \
  "$COMFY_URL/ws"
```

For each, confirm no ComfyUI request reached the Unix socket or the queue
guard. GW-15d proves the gateway and ComfyUI Basic keys are separate. GW-02b
already proves the gateway Access token is rejected by the ComfyUI application;
do not repeat it here.

## 9. Evidence and pass criteria

Save the following for every row:

- exact command, timestamp, request URL, and hostname;
- response status, headers, body, `CF-Ray`, and `Server`;
- Caddy access log line with `user_id`, URI, status, and duration;
- LiteLLM/ComfyUI/queue-guard log line when the request reaches upstream;
- Cloudflare Access log entry for allowed/denied identity and application;
- for oversized requests, `Content-Length` and origin `bytes_read`;
- for rate limits, the Caddy zone, threshold, window, status sequence, and
  `Retry-After`;
- for WebSocket, the `101` headers;
- for images, `file` output, PNG signature, and the upload/output comparison.

A row passes only when **all** of these are true:

1. the status is the expected one from the row;
2. the layer attribution is correct (Access vs Caddy vs LiteLLM vs queue guard
   vs ComfyUI);
3. the request did not reach a layer that should have rejected it;
4. the matching origin log exists or is absent as required;
5. the service is restored and the baseline check still passes.

## 10. Cleanup and restoration

- Restart LiteLLM, whisper.cpp, and ComfyUI if they were stopped.
- Remove oversized files, `/tmp/comfy-verify.png`, and `/tmp/sample.wav`.
- Remove `/tmp/gateway-verify` only after exporting the evidence you need.
- Re-run `GW-00a`, `GW-00b`, and `GW-00e` after cleanup.
- Never leave a stopped upstream or a temporary test process in place.

## 11. Known gaps this plan exposes

- Caddy rate and rolling quota state is in-memory and resets on restart. `GW-11a`
  proves the origin limiter, not durable billing accounting; a database-backed
  LiteLLM budget is required for that. Cloudflare edge rate limiting is still
  recommended for volumetric traffic that should not reach the tunnel.
- The gateway uses Basic auth, not LiteLLM virtual keys. A wrong LiteLLM key
  cannot be exercised through the public route: Caddy rejects a missing or wrong
  Basic credential before LiteLLM, and the baseline `200` proves the injected
  master key is accepted. LiteLLM key rotation is an origin check, not a public
  negative test.
- Caddy does not validate the Cloudflare Access JWT at the origin. The plan
  verifies the tunnel and Basic key but cannot prove origin JWT validation.
- Queue admission is atomic only for the single Caddy-routed guard process;
  `GW-14` exercises that path. Direct custom-node submissions inside ComfyUI
  are outside the bound. Run
  [test_queue_guard.py](../deploy/gateway/comfyui/test_queue_guard.py) for the
  concurrent boundary test.
- The WebSocket check proves the public upgrade only. Event delivery is a
  separate application check; a bare `101` does not prove execution events.
- The rolling 24-hour quotas are configured in the Caddyfile but are not
  exhausted by this public-route plan. A configuration inspection is not a
  quota pass; use a separate load test if quota behavior must be demonstrated.
