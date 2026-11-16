#!/usr/bin/env python3
"""Local WebSocket test for the ComfyUI Caddy listener.

This starts a mock WebSocket origin on a temporary Unix socket, starts Caddy
with a generated copy of ``Caddyfile``, and sends handshakes through Caddy for
both ``/comfy/ws`` and the native ``/ws`` path. It verifies that Caddy:

* accepts the Basic-authenticated WebSocket upgrade;
* rewrites ``/comfy/ws`` to ``/ws`` before proxying;
* preserves the query string; and
* forwards WebSocket frames in both directions.

Caddy is required. Set ``CADDY_BIN`` if it is not on PATH:

    CADDY_BIN=/path/to/caddy python3 deploy/gateway/comfyui/test_ws_rewrite.py
"""

from __future__ import annotations

import base64
import hashlib
import os
import shutil
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.parse import urlsplit

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
HOST = "comfy.test"
BASIC_USER = "comfyui"
BASIC_PASSWORD = "test-pass"
CADDYFILE = Path(__file__).with_name("Caddyfile")


class MockWebSocketServer(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, socket_path: str) -> None:
        self.requests: list[dict[str, str]] = []
        super().__init__(socket_path, MockWebSocketHandler)
        os.chmod(socket_path, 0o600)


class MockWebSocketHandler(socketserver.StreamRequestHandler):
    def handle(self) -> None:
        request_line = self.rfile.readline().decode("iso-8859-1").rstrip("\r\n")
        if not request_line:
            return

        headers: dict[str, str] = {}
        while True:
            line = self.rfile.readline().decode("iso-8859-1").rstrip("\r\n")
            if not line:
                break
            name, separator, value = line.partition(":")
            if not separator:
                self._bad_request("malformed header")
                return
            headers[name.strip().lower()] = value.strip()

        method, target, _version = request_line.split(" ", 2)
        parsed = urlsplit(target)
        self.server.requests.append(
            {
                "method": method,
                "path": parsed.path,
                "query": parsed.query,
                "upgrade": headers.get("upgrade", ""),
                "key": headers.get("sec-websocket-key", ""),
            }
        )

        if (
            method != "GET"
            or parsed.path != "/ws"
            or headers.get("upgrade", "").lower() != "websocket"
            or not headers.get("sec-websocket-key")
        ):
            self._bad_request("not a /ws WebSocket upgrade")
            return

        accept = base64.b64encode(
            hashlib.sha1(
                (headers["sec-websocket-key"] + WS_GUID).encode("ascii")
            ).digest()
        ).decode("ascii")
        self.wfile.write(
            (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n"
                "\r\n"
            ).encode("ascii")
        )
        self.wfile.flush()

        # A single unmasked text frame from the origin proves the upgraded
        # connection carries application data through Caddy.
        self.wfile.write(b"\x81\x05hello")
        self.wfile.flush()
        time.sleep(0.2)

    def _bad_request(self, reason: str) -> None:
        body = reason.encode("ascii")
        self.wfile.write(
            b"HTTP/1.1 400 Bad Request\r\n"
            + f"Content-Length: {len(body)}\r\n".encode("ascii")
            + b"Connection: close\r\n\r\n"
            + body
        )
        self.wfile.flush()


def free_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def caddy_binary() -> str | None:
    configured = os.environ.get("CADDY_BIN", "caddy")
    found = shutil.which(configured)
    if found:
        return found
    candidate = Path(configured)
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return str(candidate)
    return None


class ComfyWebSocketRewriteTest(unittest.TestCase):
    caddy_path: str
    temp_dir: str
    mock_socket: str
    mock_server: MockWebSocketServer
    mock_thread: threading.Thread
    caddy: subprocess.Popen[str]
    caddy_log: str
    port: int

    @classmethod
    def setUpClass(cls) -> None:
        path = caddy_binary()
        if path is None:
            raise unittest.SkipTest(
                "Caddy not found; set CADDY_BIN to a Caddy 2 binary"
            )
        cls.caddy_path = path
        cls.temp_dir = tempfile.mkdtemp(prefix="nulaunchpad-ws-")
        cls.mock_socket = str(Path(cls.temp_dir) / "mock-comfyui.sock")
        cls.port = free_loopback_port()

        cls.mock_server = MockWebSocketServer(cls.mock_socket)
        cls.mock_thread = threading.Thread(
            target=cls.mock_server.serve_forever, daemon=True
        )
        cls.mock_thread.start()

        password_hash = subprocess.run(
            [
                cls.caddy_path,
                "hash-password",
                "--plaintext",
                BASIC_PASSWORD,
            ],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        if not password_hash:
            raise AssertionError("caddy hash-password returned no hash")

        config = CADDYFILE.read_text(encoding="utf-8")
        config = config.replace(":18081 {", f":{cls.port} {{")
        config = config.replace("comfy.example.com", HOST)
        config = config.replace(
            "unix//Users/Shared/nulaunchpad/comfyui/run/comfyui.sock",
            f"unix//{cls.mock_socket}",
        )
        config_path = Path(cls.temp_dir) / "Caddyfile"
        config_path.write_text(config, encoding="utf-8")

        cls.caddy_log = str(Path(cls.temp_dir) / "caddy.log")
        log_handle = open(cls.caddy_log, "w", encoding="utf-8")
        env = os.environ.copy()
        env["COMFYUI_BCRYPT_HASH"] = password_hash
        cls.caddy = subprocess.Popen(
            [
                cls.caddy_path,
                "run",
                "--config",
                str(config_path),
                "--adapter",
                "caddyfile",
            ],
            env=env,
            stdout=log_handle,
            stderr=subprocess.STDOUT,
            text=True,
        )
        log_handle.close()

        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if cls.caddy.poll() is not None:
                raise AssertionError(
                    f"Caddy exited with {cls.caddy.returncode}:\n"
                    f"{Path(cls.caddy_log).read_text(encoding='utf-8')}"
                )
            try:
                with socket.create_connection(("127.0.0.1", cls.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        raise AssertionError(
            f"Caddy did not listen on 127.0.0.1:{cls.port}:\n"
            f"{Path(cls.caddy_log).read_text(encoding='utf-8')}"
        )

    @classmethod
    def tearDownClass(cls) -> None:
        caddy = getattr(cls, "caddy", None)
        if caddy is not None:
            caddy.terminate()
            try:
                caddy.wait(timeout=5)
            except subprocess.TimeoutExpired:
                caddy.kill()
                caddy.wait(timeout=5)
        mock_server = getattr(cls, "mock_server", None)
        if mock_server is not None:
            mock_server.shutdown()
            mock_server.server_close()
        shutil.rmtree(getattr(cls, "temp_dir", ""), ignore_errors=True)

    def _handshake(self, path: str) -> tuple[bytes, bytes, bytes]:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        auth = base64.b64encode(
            f"{BASIC_USER}:{BASIC_PASSWORD}".encode("utf-8")
        ).decode("ascii")
        request = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {HOST}\r\n"
            f"Authorization: Basic {auth}\r\n"
            "Connection: Upgrade\r\n"
            "Upgrade: websocket\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "\r\n"
        ).encode("ascii")

        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as conn:
            conn.sendall(request)
            data = b""
            while b"\r\n\r\n" not in data:
                chunk = conn.recv(4096)
                if not chunk:
                    self.fail("connection closed before WebSocket handshake")
                data += chunk
            headers, frame = data.split(b"\r\n\r\n", 1)
            while len(frame) < 7:
                chunk = conn.recv(4096)
                if not chunk:
                    self.fail("connection closed before WebSocket frame")
                frame += chunk
        return headers, frame[:7], key.encode("ascii")

    def test_comfy_prefix_rewrite_and_upgrade(self) -> None:
        prefixed_headers, prefixed_frame, prefixed_key = self._handshake(
            "/comfy/ws?clientId=prefixed"
        )
        native_headers, native_frame, native_key = self._handshake(
            "/ws?clientId=native"
        )

        for headers, frame, key in (
            (prefixed_headers, prefixed_frame, prefixed_key),
            (native_headers, native_frame, native_key),
        ):
            self.assertIn(b"HTTP/1.1 101 Switching Protocols", headers, headers)
            self.assertIn(b"Upgrade: websocket", headers, headers)
            self.assertIn(b"Connection: Upgrade", headers, headers)
            expected_accept = base64.b64encode(
                hashlib.sha1((key + WS_GUID.encode("ascii"))).digest()
            )
            self.assertIn(b"Sec-WebSocket-Accept: " + expected_accept, headers)
            self.assertEqual(frame, b"\x81\x05hello")

        self.assertEqual(
            self.mock_server.requests,
            [
                {
                    "method": "GET",
                    "path": "/ws",
                    "query": "clientId=prefixed",
                    "upgrade": "websocket",
                    "key": prefixed_key.decode("ascii"),
                },
                {
                    "method": "GET",
                    "path": "/ws",
                    "query": "clientId=native",
                    "upgrade": "websocket",
                    "key": native_key.decode("ascii"),
                },
            ],
        )
        print(
            "PASS /comfy/ws -> 101; upstream path=/ws, "
            "query=clientId=prefixed, frame=hello"
        )
        print(
            "PASS /ws -> 101; upstream path=/ws, "
            "query=clientId=native, frame=hello"
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
