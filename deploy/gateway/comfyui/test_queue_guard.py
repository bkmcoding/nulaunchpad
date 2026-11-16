#!/usr/bin/env python3
"""Concurrent admission test for queue_guard.py.

Run with the standard library only:

    python3 deploy/gateway/comfyui/test_queue_guard.py

The mock ComfyUI server accepts a prompt only after incrementing its own queue.
The guard must serialize the check and submit, so with max_queue=4 and 20
simultaneous requests exactly four should get 200 and the rest 429.
"""

from __future__ import annotations

import json
import os
import socket
import socketserver
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import queue_guard  # noqa: E402


class MockComfyState:
    def __init__(self, limit: int, delay: float = 0.05) -> None:
        self.limit = limit
        self.delay = delay
        self.lock = threading.Lock()
        self.queue: list[dict[str, int]] = []
        self.max_seen = 0
        self.violations = 0
        self.submissions = 0

    def queue_payload(self) -> dict[str, list[dict[str, int]]]:
        with self.lock:
            return {"queue_running": list(self.queue), "queue_pending": []}

    def accept(self) -> None:
        with self.lock:
            self.queue.append({"id": self.submissions})
            self.submissions += 1
            depth = len(self.queue)
            self.max_seen = max(self.max_seen, depth)
            if depth > self.limit:
                self.violations += 1
        time.sleep(self.delay)


class MockComfyHandler(socketserver.StreamRequestHandler):
    def handle(self) -> None:
        line = self.rfile.readline().decode("latin1").strip()
        if not line:
            return
        method, path, _ = line.split(" ", 2)
        path = path.split("?", 1)[0]
        headers: dict[str, str] = {}
        while True:
            header = self.rfile.readline().decode("latin1").strip()
            if not header:
                break
            key, _, value = header.partition(":")
            headers[key.lower()] = value.strip()

        if path == "/queue":
            payload = self.server.state.queue_payload()
            status = "200 OK"
        elif path == "/prompt" and method == "POST":
            length = int(headers.get("content-length", "0"))
            if length:
                self.rfile.read(length)
            self.server.state.accept()
            payload = {"prompt_id": "mock"}
            status = "200 OK"
        else:
            payload = {"error": "not found"}
            status = "404 Not Found"

        body = json.dumps(payload).encode("utf-8")
        self.wfile.write(
            f"HTTP/1.1 {status}\r\n"
            f"Content-Type: application/json\r\n"
            f"Content-Length: {len(body)}\r\n"
            f"Connection: close\r\n\r\n".encode("utf-8")
            + body
        )


class MockComfyServer(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, path: str, state: MockComfyState) -> None:
        self.state = state
        super().__init__(path, MockComfyHandler)


class QueueGuardConcurrencyTest(unittest.TestCase):
    max_queue = 4
    request_count = 20

    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.socket_path = os.path.join(self.tempdir.name, "comfyui.sock")
        self.guard_socket_path = os.path.join(self.tempdir.name, "queue-guard.sock")
        self.state = MockComfyState(self.max_queue)
        self.mock = MockComfyServer(self.socket_path, self.state)
        os.chmod(self.socket_path, 0o600)
        self.mock_thread = threading.Thread(target=self.mock.serve_forever, daemon=True)
        self.mock_thread.start()

        self.guard = queue_guard.QueueGuardUnixServer(
            self.guard_socket_path,
            "http://127.0.0.1:8188",
            self.socket_path,
            self.max_queue,
            timeout=2.0,
            submit_timeout=5.0,
        )
        self.guard_thread = threading.Thread(target=self.guard.serve_forever, daemon=True)
        self.guard_thread.start()

    def tearDown(self) -> None:
        self.guard.shutdown()
        self.guard.server_close()
        self.mock.shutdown()
        self.mock.server_close()
        self.tempdir.cleanup()

    def _submit(self) -> int:
        payload = json.dumps({"prompt": {"1": {"class_type": "Test"}}}).encode("utf-8")
        connection = queue_guard.UnixHTTPConnection(self.guard_socket_path, timeout=10)
        try:
            connection.request(
                "POST",
                "/prompt",
                body=payload,
                headers={"Content-Type": "application/json"},
            )
            response = connection.getresponse()
            response.read()
            return response.status
        finally:
            connection.close()

    def test_concurrent_prompts_do_not_exceed_limit(self) -> None:
        with ThreadPoolExecutor(max_workers=self.request_count) as executor:
            statuses = list(executor.map(lambda _: self._submit(), range(self.request_count)))

        accepted = sum(status == 200 for status in statuses)
        rejected = sum(status == 429 for status in statuses)
        self.assertEqual(accepted, self.max_queue, statuses)
        self.assertEqual(rejected, self.request_count - self.max_queue, statuses)
        self.assertEqual(self.state.max_seen, self.max_queue)
        self.assertEqual(self.state.violations, 0)
        self.assertEqual(self.state.submissions, self.max_queue)
        self.assertEqual(os.stat(self.guard_socket_path).st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main(verbosity=2)
