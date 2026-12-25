#!/usr/bin/env python3
"""Unit & integration tests for memory-broker.py using mocked upstream & lms."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

from aiohttp import web
from aiohttp.test_utils import AioHTTPTestCase, TestServer

BROKER_PATH = Path(
    "/Users/bkmac/Library/Application Support/NuLaunchpad/comfyui-gateway/memory-broker.py"
)


def load_broker():
    spec = importlib.util.spec_from_file_location("memory_broker", BROKER_PATH)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["memory_broker"] = mod
    spec.loader.exec_module(mod)
    return mod


class BrokerUnitTests(unittest.TestCase):
    def setUp(self) -> None:
        self.mod = load_broker()

    def test_estimate_prompt_gb(self) -> None:
        self.assertEqual(
            self.mod.estimate_prompt_gb({"1": {"inputs": {"unet_name": "qwen_image_2.1_bf16.safetensors"}}}),
            43.5,
        )
        self.assertEqual(
            self.mod.estimate_prompt_gb({
                "1": {"inputs": {"unet_name": "qwen-image-2.1-Q8_0.gguf"}},
                "2": {"inputs": {"clip_name": "qwen3vl_8b_int8_convrot.safetensors"}},
            }),
            18.0,
        )
        self.assertEqual(
            self.mod.estimate_prompt_gb({"1": {"inputs": {"unet_name": "qwen-image-2.1-Q8_0.gguf"}}}),
            28.0,
        )
        self.assertEqual(
            self.mod.estimate_prompt_gb({"1": {"inputs": {"clip_name": "qwen3vl_8b_bf16.safetensors"}}}),
            43.5,
        )
        self.assertEqual(
            self.mod.estimate_prompt_gb({"1": {"inputs": {"unet_name": "flux-2-klein-4b.safetensors"}}}),
            16.5,
        )
        self.assertEqual(
            self.mod.estimate_prompt_gb({"1": {"inputs": {"ckpt_name": "RealVisXL_V5.0_fp16.safetensors"}}}),
            10.0,
        )
        # Prompt text mentioning int8_convrot or flux must not lower/skew the estimate.
        self.assertEqual(
            self.mod.estimate_prompt_gb({
                "prompt": {
                    "1": {"inputs": {"unet_name": "qwen-image-2.1-Q8_0.gguf"}},
                    "2": {"inputs": {"clip_name": "qwen3vl_8b_bf16.safetensors"}},
                    "4": {"inputs": {"text": "a photo of int8_convrot flux lighting"}},
                }
            }),
            28.0,
        )

    def test_read_selected_key_fallback(self) -> None:
        with mock.patch.object(self.mod, "RESIDENT_FILE", Path("/nonexistent/resident-model")):
            self.assertEqual(self.mod.read_selected_key(), "qwen4")

    def test_load_catalog_reads_models_json(self) -> None:
        default_key, specs, threshold, _extra = self.mod.load_catalog(self.mod.MODELS_FILE)
        self.assertEqual(default_key, "qwen4")
        self.assertEqual(threshold, 8.0)
        self.assertEqual(specs["qwen4"].id, "qwen4-35b-a3b-obliterated-i1")
        self.assertEqual(specs["qwen4"].gpu, "max")
        self.assertEqual(specs["qwen3.5-9b"].id, "qwen3.5-9b")
        self.assertIsNone(specs["qwen3.6"].gpu)

    def test_orbstack_rss_gb_parses_ps(self) -> None:
        fake_ps = "\n".join(
            [
                " 1048576 /Applications/OrbStack.app/Contents/MacOS/OrbStack Helper",
                " 2097152 /Applications/OrbStack.app/Contents/Frameworks/OrbStack Helper",
                " 524288 /usr/bin/python3",
            ]
        )
        with mock.patch.object(self.mod.subprocess, "check_output", return_value=fake_ps):
            self.assertAlmostEqual(self.mod.orbstack_rss_gb(), 3.0, places=3)


class BrokerIntegrationTests(AioHTTPTestCase):
    async def get_application(self) -> web.Application:
        self.mod = load_broker()
        self.upstream_calls: list[tuple[str, str, bytes]] = []
        self.lms_calls: list[tuple[str, ...]] = []
        self.mock_loaded: list[str] = ["qwen3.6-35b-a3b-abliterated-v4"]
        self.mock_orb_gb = 13.0
        self.mock_queue = {"queue_running": [], "queue_pending": []}
        self.mock_free_status = 200
        self.mock_selected_key = "qwen3.6"

        # Spin up mock ComfyUI upstream
        upstream = web.Application(client_max_size=32 * 1024 * 1024)

        async def handle_any(req: web.Request) -> web.Response:
            body = await req.read()
            self.upstream_calls.append((req.method, req.path, body))
            if req.path == "/system_stats":
                return web.json_response({"system": {"ram_free": 30_000_000_000}})
            if req.path == "/queue":
                return web.json_response(self.mock_queue)
            if req.path == "/prompt":
                return web.json_response({"prompt_id": "test-123"})
            if req.path == "/free":
                return web.json_response({}, status=self.mock_free_status)
            if req.path == "/upload/image":
                return web.json_response({"name": "ref.png"})
            if req.path == "/view":
                return web.Response(body=b"\x89PNGFAKE", content_type="image/png")
            return web.json_response({"ok": True})

        upstream.router.add_route("*", "/{tail:.*}", handle_any)
        self.upstream_server = TestServer(upstream)
        await self.upstream_server.start_server()
        self.mod.COMFY_ORIGIN = str(self.upstream_server.make_url("")).rstrip("/")

        async def fake_loaded_ids(_session):
            return list(self.mock_loaded)

        async def fake_run_lms(*args, timeout=90.0):
            self.lms_calls.append(args)
            if args[0] == "unload" and args[1] in self.mock_loaded:
                self.mock_loaded.remove(args[1])
            elif args[0] == "load" and args[1] not in self.mock_loaded:
                self.mock_loaded.append(args[1])
            return 0, "ok"

        self.patchers = [
            mock.patch.object(self.mod, "loaded_llm_ids", side_effect=fake_loaded_ids),
            mock.patch.object(self.mod, "run_lms", side_effect=fake_run_lms),
            mock.patch.object(self.mod, "orbstack_rss_gb", side_effect=lambda: self.mock_orb_gb),
            mock.patch.object(self.mod, "read_selected_key", side_effect=lambda: self.mock_selected_key),
        ]
        for p in self.patchers:
            p.start()

        app = web.Application(client_max_size=64 * 1024 * 1024)
        app["state"] = self.mod.BrokerState()
        from aiohttp import ClientSession

        app["session"] = ClientSession()
        self.broker_app = app
        app.router.add_route("*", "/{tail:.*}", self.mod.handle_http)
        return app

    async def tearDownAsync(self) -> None:
        state = self.broker_app["state"]
        for task in (state.fallback_task, state.restore_task):
            if task and not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        await self.broker_app["session"].close()
        await self.upstream_server.close()
        for p in self.patchers:
            p.stop()
        await super().tearDownAsync()

    async def test_qwen_prompt_displaces_llm_and_skips_fallback_under_high_orb(self) -> None:
        self.mock_orb_gb = 13.0
        payload = {"prompt": {"1": {"inputs": {"unet_name": "qwen_image_2.1_bf16.safetensors"}}}}
        resp = await self.client.post("/prompt", json=payload)
        self.assertEqual(resp.status, 200)
        self.assertEqual((await resp.json())["prompt_id"], "test-123")
        state = self.broker_app["state"]
        self.assertTrue(state.displaced)
        self.assertTrue(state.comfy_warm)
        self.assertIn(("unload", "qwen3.6-35b-a3b-abliterated-v4"), self.lms_calls)
        # Wait for fallback task check (skip qwen3.5-9b since 9+13+43.5+6.3 = 71.8 > 58)
        with mock.patch.object(self.mod.asyncio, "sleep", return_value=None):
            await self.mod.load_fallback_if_fits(
                self.broker_app["session"], state, self.mock_orb_gb, 43.5
            )
        self.assertEqual(self.mock_loaded, [])

    async def test_klein_prompt_displaces_llm_and_loads_fallback_when_headroom_fits(self) -> None:
        self.mock_orb_gb = 14.0
        payload = {"prompt": {"1": {"inputs": {"unet_name": "flux-2-klein-4b.safetensors"}}}}
        resp = await self.client.post("/prompt", json=payload)
        self.assertEqual(resp.status, 200)
        state = self.broker_app["state"]
        self.assertTrue(state.displaced)
        self.assertIn(("unload", "qwen3.6-35b-a3b-abliterated-v4"), self.lms_calls)
        # 9 + 14 + 16.5 + 6.3 = 45.8 <= 58 -> qwen3.5-9b fallback loads!
        if state.fallback_task:
            state.fallback_task.cancel()
            await asyncio.gather(state.fallback_task, return_exceptions=True)
        with mock.patch.object(self.mod.asyncio, "sleep", return_value=None):
            await self.mod.load_fallback_if_fits(
                self.broker_app["session"], state, self.mock_orb_gb, 16.5
            )
        self.assertIn("qwen3.5-9b", self.mock_loaded)

    async def test_small_sdxl_prompt_keeps_llm_when_under_ceiling(self) -> None:
        self.mock_orb_gb = 8.0
        payload = {"prompt": {"1": {"inputs": {"ckpt_name": "RealVisXL_V5.0_fp16.safetensors"}}}}
        # 9 + 8 + 10 + 19.3 = 46.3 <= 58 -> keep qwen3.6
        resp = await self.client.post("/prompt", json=payload)
        self.assertEqual(resp.status, 200)
        self.assertFalse(self.broker_app["state"].displaced)
        self.assertEqual(self.mock_loaded, ["qwen3.6-35b-a3b-abliterated-v4"])

    async def test_restore_falls_back_to_qwen36_when_orb_high(self) -> None:
        self.mock_selected_key = "qwen4"
        self.mock_orb_gb = 20.5
        self.mock_loaded = ["qwen3.5-9b"]
        state = self.broker_app["state"]
        state.comfy_warm = False
        state.displaced = True
        await self.mod.restore_preferred_llm(self.broker_app["session"], state)
        self.assertEqual(self.mock_loaded, ["qwen3.6-35b-a3b-abliterated-v4"])
        self.assertFalse(state.displaced)

    async def test_restore_keeps_qwen4_with_gpu_max_under_orb_limit(self) -> None:
        self.mock_selected_key = "qwen4"
        self.mock_orb_gb = 16.5
        self.mock_loaded = ["qwen3.5-9b"]
        state = self.broker_app["state"]
        state.comfy_warm = False
        state.displaced = True
        await self.mod.restore_preferred_llm(self.broker_app["session"], state)
        self.assertEqual(self.mock_loaded, ["qwen4-35b-a3b-obliterated-i1"])
        self.assertIn(
            ("load", "qwen4-35b-a3b-obliterated-i1", "--context-length", "65536", "--parallel", "1", "--gpu", "max", "-y"),
            self.lms_calls,
        )
        self.assertFalse(state.displaced)

    async def test_restore_noop_when_not_displaced(self) -> None:
        self.mock_loaded = []
        state = self.broker_app["state"]
        state.comfy_warm = False
        state.displaced = False
        await self.mod.restore_preferred_llm(self.broker_app["session"], state)
        self.assertEqual(self.lms_calls, [])
        self.assertEqual(self.mock_loaded, [])

    async def test_idle_monitor_frees_and_restores_when_queue_empty(self) -> None:
        state = self.broker_app["state"]
        state.comfy_warm = True
        state.displaced = True
        state.last_activity = self.mod.time.monotonic() - (self.mod.IDLE_UNLOAD_SECONDS + 10)
        self.mock_queue = {"queue_running": [], "queue_pending": []}
        self.mock_loaded = ["qwen3.5-9b"]

        sleep_calls = 0

        async def stop_after_one_cycle(_delay: float) -> None:
            nonlocal sleep_calls
            sleep_calls += 1
            if sleep_calls >= 3:
                raise asyncio.CancelledError

        with mock.patch.object(self.mod.asyncio, "sleep", side_effect=stop_after_one_cycle):
            with self.assertRaises(asyncio.CancelledError):
                await self.mod.idle_monitor(self.broker_app)

        self.assertTrue(any(method == "POST" and path == "/free" for method, path, _ in self.upstream_calls))
        self.assertFalse(state.comfy_warm)
        self.assertFalse(state.displaced)
        self.assertEqual(self.mock_loaded, ["qwen3.6-35b-a3b-abliterated-v4"])

    async def test_idle_monitor_defers_free_when_queue_busy(self) -> None:
        state = self.broker_app["state"]
        state.comfy_warm = True
        state.displaced = True
        old_ts = self.mod.time.monotonic() - (self.mod.IDLE_UNLOAD_SECONDS + 10)
        state.last_activity = old_ts
        self.mock_queue = {"queue_running": [[1, "job-1"]], "queue_pending": []}
        self.mock_loaded = ["qwen3.5-9b"]

        sleep_calls = 0

        async def stop_after_poll(_delay: float) -> None:
            nonlocal sleep_calls
            sleep_calls += 1
            if sleep_calls >= 2:
                raise asyncio.CancelledError

        with mock.patch.object(self.mod.asyncio, "sleep", side_effect=stop_after_poll):
            with self.assertRaises(asyncio.CancelledError):
                await self.mod.idle_monitor(self.broker_app)

        self.assertFalse(any(method == "POST" and path == "/free" for method, path, _ in self.upstream_calls))
        self.assertTrue(state.comfy_warm)
        self.assertTrue(state.displaced)
        self.assertGreater(state.last_activity, old_ts)

    async def test_idle_monitor_defers_free_when_queue_pending(self) -> None:
        state = self.broker_app["state"]
        state.comfy_warm = True
        state.displaced = True
        old_ts = self.mod.time.monotonic() - (self.mod.IDLE_UNLOAD_SECONDS + 10)
        state.last_activity = old_ts
        self.mock_queue = {"queue_running": [], "queue_pending": [[2, "job-2"]]}
        self.mock_loaded = ["qwen3.5-9b"]

        sleep_calls = 0

        async def stop_after_poll(_delay: float) -> None:
            nonlocal sleep_calls
            sleep_calls += 1
            if sleep_calls >= 2:
                raise asyncio.CancelledError

        with mock.patch.object(self.mod.asyncio, "sleep", side_effect=stop_after_poll):
            with self.assertRaises(asyncio.CancelledError):
                await self.mod.idle_monitor(self.broker_app)

        self.assertFalse(any(method == "POST" and path == "/free" for method, path, _ in self.upstream_calls))
        self.assertTrue(state.comfy_warm)
        self.assertTrue(state.displaced)
        self.assertGreater(state.last_activity, old_ts)

    async def test_binary_upload_and_view_passthrough(self) -> None:
        data = b"binary-image-bytes-12345"
        r1 = await self.client.post("/upload/image", data=data)
        self.assertEqual(r1.status, 200)
        self.assertEqual((await r1.json())["name"], "ref.png")
        r2 = await self.client.get("/view?filename=test.png")
        self.assertEqual(r2.status, 200)
        self.assertEqual(await r2.read(), b"\x89PNGFAKE")

    async def test_upstream_down_returns_502(self) -> None:
        await self.upstream_server.close()
        resp = await self.client.get("/system_stats")
        self.assertEqual(resp.status, 502)
        body = await resp.json()
        self.assertEqual(body["error"], "comfyui_upstream_unavailable")


if __name__ == "__main__":
    unittest.main(verbosity=2)
