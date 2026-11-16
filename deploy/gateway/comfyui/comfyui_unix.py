#!/usr/bin/env python3
"""Run ComfyUI with an aiohttp Unix socket instead of a TCP listener.

ComfyUI's CLI only accepts an IP address for --listen, so this small launcher
substitutes aiohttp's UnixSite for TCPSite before importing ComfyUI. The socket
lives in a 0700 directory owned by the comfyui service user and is chmod 0600
after binding. A non-comfyui local account cannot connect to it.

This launcher deliberately does not create a TCP listener. If ComfyUI changes
its server startup code, verify this wrapper and the socket permission checks
before upgrading.
"""

from __future__ import annotations

import os
import runpy
import sys

from aiohttp import web

DEFAULT_SOCKET = "/Users/Shared/nulaunchpad/comfyui/run/comfyui.sock"
SOCKET_PATH = os.environ.get("COMFYUI_SOCKET", DEFAULT_SOCKET)
APP_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ComfyUI")


class UnixTCPSite(web.UnixSite):
    """Accept the TCPSite call signature and bind a Unix socket instead."""

    def __init__(
        self,
        runner: web.AppRunner,
        host: str | None = None,
        port: int | None = None,
        *,
        shutdown_timeout: float = 60.0,
        ssl_context=None,
        backlog: int = 128,
        **_kwargs,
    ) -> None:
        super().__init__(
            runner,
            SOCKET_PATH,
            shutdown_timeout=shutdown_timeout,
            ssl_context=ssl_context,
            backlog=backlog,
        )

    async def start(self) -> None:
        await super().start()
        os.chmod(SOCKET_PATH, 0o600)
        print(f"ComfyUI listening on unix://{SOCKET_PATH}", flush=True)


def main() -> None:
    # The launcher must not create a TCP listener by accident if a future
    # ComfyUI version changes its server code.
    if os.getenv("COMFYUI_ALLOW_TCP", "").lower() in {"1", "true", "yes"}:
        raise SystemExit("refusing COMFYUI_ALLOW_TCP: this deployment is Unix-socket only")

    os.umask(0o077)
    os.makedirs(os.path.dirname(SOCKET_PATH), mode=0o700, exist_ok=True)
    try:
        os.unlink(SOCKET_PATH)
    except FileNotFoundError:
        pass

    web.TCPSite = UnixTCPSite
    sys.path.insert(0, APP_DIR)
    os.chdir(APP_DIR)
    runpy.run_path(os.path.join(APP_DIR, "main.py"), run_name="__main__")


if __name__ == "__main__":
    main()
