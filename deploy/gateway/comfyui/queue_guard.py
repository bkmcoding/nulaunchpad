#!/usr/bin/env python3
"""Loopback admission control for ComfyUI prompts.

Caddy sends ``POST /prompt`` to this guard instead of directly to ComfyUI. The
guard serializes the queue check and the upstream submission with a process-wide
lock, so a batch of concurrent prompts cannot all pass the check before ComfyUI
increments its queue. The lock is held only while the guard reads ``/queue`` and
waits for ComfyUI's ``/prompt`` response; request bodies are read before the
lock is acquired.

``GET /check`` remains a diagnostic endpoint and is intentionally approximate:
it does not reserve a slot. Only the single guard process protected by the
launchd job is assumed; do not run multiple queue-guard processes against the
same ComfyUI instance.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import socket
import socketserver
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MAX_RESPONSE_BYTES = 1 << 20
MAX_PROMPT_BYTES = 4 << 20
DEFAULT_GUARD_SOCKET = "/Users/Shared/nulaunchpad/comfyui/run/queue-guard.sock"


class UnixHTTPConnection(http.client.HTTPConnection):
    """HTTPConnection that connects to a Unix domain socket."""

    def __init__(self, path: str, timeout: float) -> None:
        super().__init__("localhost", timeout=timeout)
        self.socket_path = path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.socket_path)


class QueueGuardHandler(BaseHTTPRequestHandler):
    server_version = "ComfyUIQueueGuard/1.0"
    protocol_version = "HTTP/1.1"

    def _send_json(self, status: int, payload: dict[str, object]) -> None:
        body = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if status in (429, 502, 503):
            self.send_header("Retry-After", "5")
        if "queue" in payload:
            self.send_header("X-ComfyUI-Queue", str(payload["queue"]))
        self.end_headers()
        self.wfile.write(body)

    def _fetch_queue(self) -> tuple[list[object], list[object]]:
        connection = self.server.connect(self.server.timeout)
        try:
            connection.request("GET", "/queue")
            response = connection.getresponse()
            if response.status != 200:
                raise ValueError(f"unexpected /queue status {response.status}")
            raw = response.read(MAX_RESPONSE_BYTES + 1)
        finally:
            connection.close()
        if len(raw) > MAX_RESPONSE_BYTES:
            raise ValueError("queue response too large")
        data = json.loads(raw)
        running = data.get("queue_running")
        pending = data.get("queue_pending")
        if not isinstance(running, list) or not isinstance(pending, list):
            raise ValueError("unexpected /queue response shape")
        return running, pending

    def _queue_payload(
        self,
        running: list[object],
        pending: list[object],
    ) -> dict[str, object]:
        return {
            "queue": len(running) + len(pending),
            "running": len(running),
            "pending": len(pending),
            "max_queue": self.server.max_queue,
        }

    def _read_exact(self, length: int) -> bytes | None:
        body = self.rfile.read(length)
        if len(body) != length:
            self.close_connection = True
            self._send_json(400, {"error": "incomplete request body"})
            return None
        return body

    def _read_chunked_body(self) -> bytes | None:
        body = bytearray()
        while True:
            line = self.rfile.readline(1024)
            if not line:
                self.close_connection = True
                self._send_json(400, {"error": "incomplete chunked body"})
                return None
            try:
                size = int(line.split(b";", 1)[0].strip(), 16)
            except ValueError:
                self.close_connection = True
                self._send_json(400, {"error": "invalid chunk size"})
                return None
            if size == 0:
                # Consume optional trailers through the final blank line.
                while True:
                    trailer = self.rfile.readline(1024)
                    if not trailer or trailer in (b"\r\n", b"\n"):
                        break
                return bytes(body)
            if len(body) + size > MAX_PROMPT_BYTES:
                self.close_connection = True
                self._send_json(413, {"error": "prompt body too large"})
                return None
            chunk = self.rfile.read(size)
            if len(chunk) != size or self.rfile.read(2) != b"\r\n":
                self.close_connection = True
                self._send_json(400, {"error": "incomplete chunked body"})
                return None
            body.extend(chunk)

    def _read_body(self) -> bytes | None:
        transfer_encoding = self.headers.get("Transfer-Encoding", "").lower()
        if "chunked" in transfer_encoding:
            return self._read_chunked_body()

        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            self.close_connection = True
            self._send_json(411, {"error": "Content-Length required"})
            return None
        try:
            length = int(raw_length)
        except ValueError:
            self.close_connection = True
            self._send_json(400, {"error": "invalid Content-Length"})
            return None
        if length < 0:
            self.close_connection = True
            self._send_json(400, {"error": "invalid Content-Length"})
            return None
        if length > MAX_PROMPT_BYTES:
            self.close_connection = True
            self._send_json(413, {"error": "prompt body too large"})
            return None
        return self._read_exact(length)

    def _submit_prompt(self, body: bytes) -> tuple[int, str | None, bytes]:
        connection = self.server.connect(self.server.submit_timeout)
        try:
            headers: dict[str, str] = {}
            content_type = self.headers.get("Content-Type")
            if content_type:
                headers["Content-Type"] = content_type
            accept = self.headers.get("Accept")
            if accept:
                headers["Accept"] = accept
            connection.request("POST", "/prompt", body=body, headers=headers)
            response = connection.getresponse()
            response_body = response.read(MAX_RESPONSE_BYTES + 1)
            if len(response_body) > MAX_RESPONSE_BYTES:
                raise ValueError("prompt response too large")
            return (
                response.status,
                response.getheader("Content-Type"),
                response_body,
            )
        finally:
            connection.close()

    def _send_upstream(self, status: int, content_type: str | None, body: bytes) -> None:
        self.send_response(status)
        if content_type:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path.split("?", 1)[0] != "/check":
            self._send_json(404, {"error": "not found"})
            return

        try:
            running, pending = self._fetch_queue()
        except (http.client.HTTPException, TimeoutError, OSError, ValueError) as exc:
            print(f"queue check failed: {exc}", file=sys.stderr, flush=True)
            self._send_json(503, {"error": "queue unavailable"})
            return

        payload = self._queue_payload(running, pending)
        if payload["queue"] >= self.server.max_queue:
            self._send_json(429, payload)
            return
        self._send_json(200, payload)

    def do_POST(self) -> None:
        if self.path.split("?", 1)[0] != "/prompt":
            self.close_connection = True
            self._send_json(404, {"error": "not found"})
            return

        body = self._read_body()
        if body is None:
            return

        # This is the admission transaction. Holding the lock across both the
        # queue read and ComfyUI's /prompt response prevents concurrent callers
        # from all observing the same pre-submission queue depth.
        with self.server.admission_lock:
            try:
                running, pending = self._fetch_queue()
            except (http.client.HTTPException, TimeoutError, OSError, ValueError) as exc:
                print(f"queue check failed: {exc}", file=sys.stderr, flush=True)
                self._send_json(503, {"error": "queue unavailable"})
                return

            payload = self._queue_payload(running, pending)
            if payload["queue"] >= self.server.max_queue:
                self._send_json(429, payload)
                return

            try:
                status, content_type, response_body = self._submit_prompt(body)
            except (http.client.HTTPException, TimeoutError, OSError, ValueError) as exc:
                print(f"prompt submit failed: {exc}", file=sys.stderr, flush=True)
                self._send_json(502, {"error": "prompt upstream unavailable"})
                return

        self._send_upstream(status, content_type, response_body)

    def address_string(self) -> str:
        # BaseHTTPRequestHandler assumes a (host, port) client address; Unix
        # stream servers use an empty client address.
        if isinstance(self.client_address, tuple) and self.client_address:
            return super().address_string()
        return "unix"

    def log_message(self, fmt: str, *args: object) -> None:
        print(f"{self.address_string()} {fmt % args}", flush=True)


def _configure_guard_server(
    server: object,
    upstream: str,
    comfy_socket: str,
    max_queue: int,
    timeout: float,
    submit_timeout: float,
) -> None:
    server.upstream = upstream.rstrip("/")
    parsed = urlsplit(server.upstream)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("upstream must be an http(s) URL")
    server.upstream_host = parsed.hostname
    server.upstream_port = parsed.port or (443 if parsed.scheme == "https" else 80)
    server.comfy_socket = comfy_socket
    server.max_queue = max_queue
    server.timeout = timeout
    server.submit_timeout = submit_timeout
    server.admission_lock = threading.Lock()


def _connect_upstream(server: object, timeout: float) -> http.client.HTTPConnection:
    if server.comfy_socket:
        return UnixHTTPConnection(server.comfy_socket, timeout)
    return http.client.HTTPConnection(
        server.upstream_host,
        server.upstream_port,
        timeout=timeout,
    )


class QueueGuardServer(ThreadingHTTPServer):
    """TCP listener retained for local diagnostics and tests."""

    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        address: tuple[str, int],
        upstream: str,
        comfy_socket: str,
        max_queue: int,
        timeout: float,
        submit_timeout: float = 30.0,
    ) -> None:
        super().__init__(address, QueueGuardHandler)
        _configure_guard_server(
            self, upstream, comfy_socket, max_queue, timeout, submit_timeout
        )

    def connect(self, timeout: float) -> http.client.HTTPConnection:
        return _connect_upstream(self, timeout)


class QueueGuardUnixServer(socketserver.ThreadingUnixStreamServer):
    """Production listener: a mode-0600 socket in the comfyui run directory."""

    daemon_threads = True
    allow_reuse_address = True
    # Python 3.12 defaults TCPServer.request_queue_size to 5. Concurrent prompt
    # submissions can fill that backlog before the accept loop catches up, so
    # give the guard room to accept a realistic burst.
    request_queue_size = 128

    def __init__(
        self,
        socket_path: str,
        upstream: str,
        comfy_socket: str,
        max_queue: int,
        timeout: float,
        submit_timeout: float = 30.0,
    ) -> None:
        self.socket_path = socket_path
        try:
            os.unlink(socket_path)
        except FileNotFoundError:
            pass
        super().__init__(socket_path, QueueGuardHandler)
        os.chmod(socket_path, 0o600)
        _configure_guard_server(
            self, upstream, comfy_socket, max_queue, timeout, submit_timeout
        )

    def connect(self, timeout: float) -> http.client.HTTPConnection:
        return _connect_upstream(self, timeout)

    def server_close(self) -> None:
        super().server_close()
        try:
            os.unlink(self.socket_path)
        except FileNotFoundError:
            pass


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--guard-socket",
        default=DEFAULT_GUARD_SOCKET,
        help="mode-0600 Unix socket for the guard (production default)",
    )
    parser.add_argument(
        "--listen",
        default=None,
        help="TCP diagnostic/test listener; requires --port (loopback only)",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help="TCP diagnostic/test port; requires --listen",
    )
    parser.add_argument("--upstream", default="http://127.0.0.1:8188")
    parser.add_argument(
        "--comfy-socket",
        default="",
        help="ComfyUI Unix socket; when set, --upstream is ignored",
    )
    parser.add_argument("--max-queue", type=int, default=8)
    parser.add_argument("--timeout", type=float, default=2.0)
    parser.add_argument("--submit-timeout", type=float, default=30.0)
    args = parser.parse_args()
    if args.max_queue < 1:
        parser.error("--max-queue must be at least 1")
    if args.timeout <= 0:
        parser.error("--timeout must be positive")
    if args.submit_timeout <= 0:
        parser.error("--submit-timeout must be positive")
    if (args.listen is None) != (args.port is None):
        parser.error("--listen and --port must be supplied together")
    if args.listen is not None and args.listen not in ("127.0.0.1", "::1", "localhost"):
        parser.error("refusing non-loopback listen address")
    return args


def main() -> int:
    args = parse_args()
    target = args.comfy_socket or args.upstream
    if args.listen is not None and args.port is not None:
        server = QueueGuardServer(
            (args.listen, args.port),
            args.upstream,
            args.comfy_socket,
            args.max_queue,
            args.timeout,
            args.submit_timeout,
        )
        listener = f"{args.listen}:{args.port}"
    else:
        os.umask(0o077)
        os.makedirs(os.path.dirname(args.guard_socket), mode=0o700, exist_ok=True)
        server = QueueGuardUnixServer(
            args.guard_socket,
            args.upstream,
            args.comfy_socket,
            args.max_queue,
            args.timeout,
            args.submit_timeout,
        )
        listener = f"unix://{args.guard_socket}"
    print(
        f"queue guard listening on {listener}, "
        f"upstream={target}, max_queue={args.max_queue}",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
