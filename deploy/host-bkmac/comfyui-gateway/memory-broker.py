#!/usr/bin/env python3
"""Transparent ComfyUI memory-broker proxy on 127.0.0.1:8189 -> 127.0.0.1:8188.

Coordinates unified memory between LM Studio, ComfyUI, and OrbStack (Pterodactyl /
modded Minecraft) on a 64 GB Apple Silicon host:
- Before forwarding POST /prompt, estimates ComfyUI draw memory + OrbStack RSS.
  If projected RAM exceeds the safe physical budget, unloads the large resident
  LLM and (when headroom permits) loads qwen3.5-9b as a lightweight
  draw-time fallback so external chat callers stay online.
- After ComfyUI's queue stays idle for IDLE_UNLOAD_SECONDS, calls POST /free on
  ComfyUI to release MPS weights and restores the preferred LLM (falling back to
  qwen3.6-35b-a3b-abliterated-v4 when OrbStack is using >= 20 GB).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import pathlib
import subprocess
import time
from dataclasses import dataclass
from typing import Any

from aiohttp import ClientError, ClientSession, ClientTimeout, WSMsgType, web

LISTEN_HOST = os.environ.get("BROKER_HOST", "127.0.0.1")
LISTEN_PORT = int(os.environ.get("BROKER_PORT", "8189"))
COMFY_ORIGIN = os.environ.get("COMFY_ORIGIN", "http://127.0.0.1:8188").rstrip("/")
LMSTUDIO_API = os.environ.get("LMSTUDIO_API", "http://127.0.0.1:1234/api/v0/models")
LMS_BIN = os.environ.get("LMS_BIN", str(pathlib.Path.home() / ".lmstudio/bin/lms"))
LLM_HOME = pathlib.Path(
    os.environ.get("LLM_HOME", str(pathlib.Path.home() / "Library/Application Support/NuLaunchpad/llm"))
)
RESIDENT_FILE = LLM_HOME / "resident-model"
MODELS_FILE = pathlib.Path(os.environ.get("MODELS_FILE", str(LLM_HOME / "models.json")))

SAFE_RAM_CEILING_GB = float(os.environ.get("BROKER_RAM_CEILING_GB", "58.0"))
MACOS_RESERVE_GB = float(os.environ.get("BROKER_MACOS_RESERVE_GB", "9.0"))
IDLE_UNLOAD_SECONDS = int(os.environ.get("BROKER_IDLE_SECONDS", "300"))
IDLE_POLL_SECONDS = int(os.environ.get("BROKER_POLL_SECONDS", "30"))
ORBSTACK_QWEN4_LIMIT_GB = float(os.environ.get("BROKER_ORBSTACK_QWEN4_LIMIT_GB", "20.0"))

@dataclass(frozen=True)
class ModelSpec:
    id: str
    size_gb: float
    context: int
    parallel: int = 1
    gpu: str | None = None


def load_catalog(path: pathlib.Path) -> tuple[str, dict[str, ModelSpec], float, set[str]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    specs: dict[str, ModelSpec] = {}
    for key, raw in data["models"].items():
        gpu = raw.get("gpu") or None
        specs[key] = ModelSpec(
            id=raw["id"],
            size_gb=float(raw["size_gb"]),
            context=int(raw["context"]),
            parallel=int(raw.get("parallel", 1)),
            gpu=gpu,
        )
    threshold = float(data.get("large_model_threshold_gb", 8.0))
    extra_large = set(data.get("extra_large_model_ids", []))
    return str(data["default_key"]), specs, threshold, extra_large


DEFAULT_KEY, MODEL_SPECS, LARGE_MODEL_THRESHOLD_GB, EXTRA_LARGE_MODEL_IDS = load_catalog(MODELS_FILE)

FALLBACK_KEY = os.environ.get("BROKER_FALLBACK_KEY", "qwen3.5-9b")

MODEL_ID_TO_SIZE_GB = {spec.id: spec.size_gb for spec in MODEL_SPECS.values()}
LARGE_MODEL_IDS = {
    spec.id for spec in MODEL_SPECS.values() if spec.size_gb > LARGE_MODEL_THRESHOLD_GB
} | EXTRA_LARGE_MODEL_IDS

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("comfyui-broker")


class BrokerState:
    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.comfy_warm = False
        self.last_activity = 0.0
        self.displaced = False
        self.restore_task: asyncio.Task[None] | None = None
        self.fallback_task: asyncio.Task[None] | None = None


def read_selected_key() -> str:
    try:
        key = RESIDENT_FILE.read_text(encoding="utf-8").strip()
        if key in MODEL_SPECS:
            return key
    except OSError:
        pass
    return DEFAULT_KEY


def orbstack_rss_gb() -> float:
    try:
        out = subprocess.check_output(
            ["ps", "-axo", "rss=,comm="],
            text=True,
            timeout=3,
        )
    except Exception as exc:
        log.warning("ps failed while measuring OrbStack RSS: %s", exc)
        return 8.5

    total_kb = 0
    for line in out.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) != 2:
            continue
        rss_str, comm = parts
        if "OrbStack" in comm:
            try:
                total_kb += int(rss_str)
            except ValueError:
                continue
    return total_kb / (1024.0 * 1024.0)


_LOADER_KEYS = ("unet_name", "clip_name", "ckpt_name", "lora_name", "model_name", "vae_name")


def _loader_model_names(payload: dict[str, Any]) -> str:
    """Collect only model filename inputs from ComfyUI workflow nodes (ignores prompt text)."""
    graph = payload.get("prompt") if isinstance(payload.get("prompt"), dict) else payload
    names: list[str] = []
    if isinstance(graph, dict):
        for node in graph.values():
            if not isinstance(node, dict):
                continue
            inputs = node.get("inputs")
            if not isinstance(inputs, dict):
                continue
            for key in _LOADER_KEYS:
                val = inputs.get(key)
                if isinstance(val, str):
                    names.append(val.lower())
    return " ".join(names)


def estimate_prompt_gb(payload: dict[str, Any]) -> float:
    raw = _loader_model_names(payload)
    if "qwen-image-2.1-q8_0.gguf" in raw or "qwen_image_2.1_q8_0.gguf" in raw:
        # Measured 10.80 GB ram_drop / 8.54 GB RSS with int8_convrot encoder;
        # keep headroom for larger canvases or up to 6 reference images.
        return 18.0 if "int8_convrot" in raw else 28.0
    if "qwen_image" in raw or "qwen3vl" in raw or "qwen_2.5_vl" in raw:
        # Measured peak RSS on M1 Max for 1024x1024 Qwen-Image 2.1 bf16 + qwen3vl_8b_bf16 is 43.10 GB.
        return 43.5
    if "flux" in raw or "klein" in raw or "krea" in raw or "moss" in raw or "z_image" in raw:
        return 16.5
    return 10.0


async def loaded_llm_ids(session: ClientSession) -> list[str]:
    try:
        async with session.get(LMSTUDIO_API, timeout=ClientTimeout(total=3)) as resp:
            if resp.status != 200:
                return []
            data = await resp.json()
    except Exception:
        return []
    models = data.get("data", data) if isinstance(data, dict) else data
    if not isinstance(models, list):
        return []
    return [
        m["id"]
        for m in models
        if isinstance(m, dict) and m.get("state") == "loaded" and isinstance(m.get("id"), str)
    ]


async def run_lms(*args: str, timeout: float = 90.0) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        LMS_BIN,
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return 124, "lms timed out"
    return proc.returncode or 0, stdout.decode("utf-8", errors="replace").strip()


async def unload_models(model_ids: list[str]) -> None:
    for mid in model_ids:
        rc, out = await run_lms("unload", mid, timeout=30.0)
        log.info("lms unload %s rc=%d %s", mid, rc, out[:200])


async def load_spec(key: str) -> None:
    spec = MODEL_SPECS[key]
    args = [
        "load",
        spec.id,
        "--context-length",
        str(spec.context),
        "--parallel",
        str(spec.parallel),
    ]
    if spec.gpu:
        args.extend(["--gpu", spec.gpu])
    args.append("-y")
    rc, out = await run_lms(*args, timeout=120.0)
    log.info("lms load %s rc=%d %s", spec.id, rc, out[:200])


async def load_fallback_if_fits(session: ClientSession, state: BrokerState, orb_gb: float, comfy_gb: float) -> None:
    await asyncio.sleep(2.0)
    async with state.lock:
        if not state.comfy_warm:
            return
        loaded = await loaded_llm_ids(session)
        if loaded:
            return
        fb_spec = MODEL_SPECS[FALLBACK_KEY]
        projected = MACOS_RESERVE_GB + orb_gb + comfy_gb + fb_spec.size_gb
        if projected > SAFE_RAM_CEILING_GB:
            log.info(
                "Skipping %s fallback during draw (projected %.1f GB > %.1f GB ceiling)",
                FALLBACK_KEY,
                projected,
                SAFE_RAM_CEILING_GB,
            )
            return
        log.info("Loading %s fallback during draw (projected %.1f GB)", FALLBACK_KEY, projected)
        await load_spec(FALLBACK_KEY)


async def prepare_memory_for_prompt(session: ClientSession, state: BrokerState, payload: dict[str, Any]) -> None:
    comfy_gb = estimate_prompt_gb(payload)
    orb_gb = orbstack_rss_gb()
    async with state.lock:
        loaded = await loaded_llm_ids(session)
        llm_gb = sum(MODEL_ID_TO_SIZE_GB.get(mid, 20.0) for mid in loaded)
        projected = MACOS_RESERVE_GB + orb_gb + comfy_gb + llm_gb
        log.info(
            "Prompt check: orb=%.1fGB comfy_est=%.1fGB llm=%.1fGB (%s) -> projected=%.1fGB",
            orb_gb,
            comfy_gb,
            llm_gb,
            loaded,
            projected,
        )
        if projected > SAFE_RAM_CEILING_GB:
            large_loaded = [
                mid for mid in loaded
                if mid in LARGE_MODEL_IDS or MODEL_ID_TO_SIZE_GB.get(mid, 0) > LARGE_MODEL_THRESHOLD_GB
            ]
            if large_loaded:
                await unload_models(large_loaded)
                state.displaced = True
                if state.fallback_task and not state.fallback_task.done():
                    state.fallback_task.cancel()
                state.fallback_task = asyncio.create_task(
                    load_fallback_if_fits(session, state, orb_gb, comfy_gb)
                )
        state.comfy_warm = True
        state.last_activity = time.monotonic()


async def restore_preferred_llm(session: ClientSession, state: BrokerState) -> None:
    async with state.lock:
        if state.comfy_warm or not state.displaced:
            return
        target_key = read_selected_key()
        orb_gb = orbstack_rss_gb()
        if target_key == "qwen4" and orb_gb >= ORBSTACK_QWEN4_LIMIT_GB:
            log.info(
                "OrbStack is %.1f GB (>= %.1f GB); restoring qwen3.6 instead of qwen4",
                orb_gb,
                ORBSTACK_QWEN4_LIMIT_GB,
            )
            target_key = "qwen3.6"

        target_id = MODEL_SPECS[target_key].id
        loaded = await loaded_llm_ids(session)
        if target_id in loaded:
            state.displaced = False
            return

        other_loaded = [mid for mid in loaded if mid != target_id]
        if other_loaded:
            await unload_models(other_loaded)
        await load_spec(target_key)
        state.displaced = False


async def idle_monitor(app: web.Application) -> None:
    session: ClientSession = app["session"]
    state: BrokerState = app["state"]
    while True:
        await asyncio.sleep(IDLE_POLL_SECONDS)
        try:
            if not state.comfy_warm:
                continue
            idle_for = time.monotonic() - state.last_activity
            if idle_for < IDLE_UNLOAD_SECONDS:
                continue

            async with session.get(f"{COMFY_ORIGIN}/queue", timeout=ClientTimeout(total=5)) as resp:
                if resp.status != 200:
                    continue
                q = await resp.json()
            if q.get("queue_running") or q.get("queue_pending"):
                state.last_activity = time.monotonic()
                continue

            log.info("ComfyUI idle for %.0fs with empty queue; freeing MPS memory", idle_for)
            async with session.post(
                f"{COMFY_ORIGIN}/free",
                json={"unload_models": True, "free_memory": True},
                timeout=ClientTimeout(total=15),
            ) as free_resp:
                log.info("ComfyUI /free returned HTTP %d", free_resp.status)

            state.comfy_warm = False
            await asyncio.sleep(5.0)
            await restore_preferred_llm(session, state)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("Idle monitor iteration failed: %s", exc)


async def proxy_websocket(request: web.Request) -> web.WebSocketResponse:
    ws_server = web.WebSocketResponse()
    await ws_server.prepare(request)
    session: ClientSession = request.app["session"]
    target_url = f"{COMFY_ORIGIN.replace('http://', 'ws://', 1).replace('https://', 'wss://', 1)}{request.rel_url}"
    async with session.ws_connect(target_url) as ws_client:
        async def relay(src: Any, dst: Any) -> None:
            async for msg in src:
                if msg.type == WSMsgType.TEXT:
                    await dst.send_str(msg.data)
                elif msg.type == WSMsgType.BINARY:
                    await dst.send_bytes(msg.data)
                elif msg.type == WSMsgType.CLOSE:
                    await dst.close()

        await asyncio.gather(relay(ws_server, ws_client), relay(ws_client, ws_server), return_exceptions=True)
    return ws_server


async def handle_http(request: web.Request) -> web.StreamResponse:
    if request.headers.get("Upgrade", "").lower() == "websocket":
        return await proxy_websocket(request)

    session: ClientSession = request.app["session"]
    state: BrokerState = request.app["state"]
    target_url = f"{COMFY_ORIGIN}{request.rel_url}"
    body = await request.read()

    if request.method == "POST" and request.path == "/prompt":
        try:
            payload = json.loads(body) if body else {}
        except json.JSONDecodeError:
            payload = {}
        await prepare_memory_for_prompt(session, state, payload)
    elif request.method == "POST" and request.path == "/free":
        state.comfy_warm = False
        if state.restore_task and not state.restore_task.done():
            state.restore_task.cancel()

    hop_by_hop = {"host", "content-length", "transfer-encoding", "connection", "keep-alive"}
    headers = {k: v for k, v in request.headers.items() if k.lower() not in hop_by_hop}

    try:
        async with session.request(
            request.method,
            target_url,
            headers=headers,
            data=body if body else None,
            allow_redirects=False,
            timeout=ClientTimeout(total=None, sock_connect=10, sock_read=600),
        ) as upstream:
            resp_headers = {k: v for k, v in upstream.headers.items() if k.lower() not in hop_by_hop}
            resp = web.StreamResponse(status=upstream.status, headers=resp_headers)
            await resp.prepare(request)
            async for chunk in upstream.content.iter_chunked(65536):
                await resp.write(chunk)
            await resp.write_eof()

            if request.method == "POST" and request.path == "/free" and 200 <= upstream.status < 300:
                async def delayed_restore() -> None:
                    await asyncio.sleep(6.0)
                    await restore_preferred_llm(session, state)

                state.restore_task = asyncio.create_task(delayed_restore())

            return resp
    except ClientError as exc:
        log.warning("Upstream ComfyUI error on %s %s: %s", request.method, request.path, exc)
        return web.json_response({"error": "comfyui_upstream_unavailable"}, status=502)


async def on_startup(app: web.Application) -> None:
    app["session"] = ClientSession()
    app["state"] = BrokerState()
    app["monitor"] = asyncio.create_task(idle_monitor(app))


async def on_cleanup(app: web.Application) -> None:
    state: BrokerState = app["state"]
    tasks = [app["monitor"]]
    for task in (state.fallback_task, state.restore_task):
        if task and not task.done():
            tasks.append(task)
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await app["session"].close()


def main() -> None:
    app = web.Application(client_max_size=64 * 1024 * 1024)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    app.router.add_route("*", "/{tail:.*}", handle_http)
    web.run_app(app, host=LISTEN_HOST, port=LISTEN_PORT, access_log=None)


if __name__ == "__main__":
    main()
