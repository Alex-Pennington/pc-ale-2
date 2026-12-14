"""Run over the private QEMU SSH forward, inside the booted image."""
import asyncio
import json
from pathlib import Path
import subprocess
import time

import websockets


def check_absent():
    for name in ("gale-term", "appliance-core"):
        state = subprocess.check_output(
            ["systemctl", "show", "-P", "LoadState", name + ".service"], text=True)
        if state.strip() != "not-found":
            raise SystemExit(f"unexpected {name} unit")
    for root in ("/opt", "/usr", "/etc"):
        for path in Path(root).rglob("*"):
            if path.name in {"gale-term", "gale_term.py", "gale-term-launch",
                             "appliance-core", "appliance-core-launch",
                             "gale-term.service", "appliance-core.service"}:
                raise SystemExit(f"unexpected {path}")


async def sample():
    async with websockets.connect("ws://127.0.0.1:4101/ws", open_timeout=2, close_timeout=1) as ws:
        await ws.send('{"cmd":"status"}')
        reply = json.loads(await asyncio.wait_for(ws.recv(), 2))
        if reply.get("ok") is not True:
            raise ValueError("status did not return ok:true")
    subprocess.run(["systemctl", "is-active", "--quiet", "gale-kiosk.service"], check=True)
    subprocess.run(["pgrep", "-u", "gale-kiosk", "-x", "chromium"],
                   stdout=subprocess.DEVNULL, check=True)


async def main():
    check_absent()
    deadline = time.monotonic() + 90
    since = None
    while time.monotonic() < deadline:
        try:
            await sample()
        except (OSError, asyncio.TimeoutError, ValueError, websockets.WebSocketException,
                subprocess.CalledProcessError) as error:
            since = None
            print(type(error).__name__, "waiting for kiosk and status", flush=True)
        else:
            if since is None:
                since = time.monotonic()
            if time.monotonic() - since >= 10:
                print("PASS: WebSocket ok:true and kiosk active for 10s, terminal and core absent")
                return
        await asyncio.sleep(1)
    raise SystemExit("no stable kiosk and status within 90s")


if __name__ == "__main__":
    asyncio.run(main())
