"""Two-station coordinator and remote loopback WebSocket client (stdlib only)."""
import argparse
import base64
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shlex
import signal
import socket
import subprocess
import sys
import time

ADDRESS = ("127.0.0.1", 4111)
ROOT = Path(__file__).resolve().parent.parent


def upgrade(sock, stream):
    key = base64.b64encode(os.urandom(16)).decode()
    sock.sendall(("GET /ws HTTP/1.1\r\nHost: 127.0.0.1:4111\r\n"
                  "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n"
                  f"Sec-WebSocket-Key: {key}\r\n\r\n").encode())
    digest = hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode())
    if not stream.readline().startswith(b"HTTP/1.1 101 "):
        raise RuntimeError("WebSocket upgrade refused")
    headers = {}
    while (line := stream.readline()) != b"\r\n":
        name, value = line.split(b":", 1)
        headers[name.lower()] = value.strip()
    if headers.get(b"sec-websocket-accept") != base64.b64encode(digest.digest()):
        raise RuntimeError("bad WebSocket accept")


def exchange(sock, stream, data):
    n = len(data)
    size = bytes([128 + n]) if n < 126 else b"\xfe" + n.to_bytes(2, "big")
    mask = os.urandom(4)
    sock.sendall(b"\x81" + size + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))
    # pcale-host returns one unmasked final text frame per request.
    opcode, length = stream.read(2)
    if opcode != 129 or length > 127:
        raise RuntimeError("unexpected WebSocket frame")
    if length >= 126:
        length = int.from_bytes(stream.read(2 if length == 126 else 8), "big")
    if length > 16 * 1024 * 1024:
        raise RuntimeError("oversize WebSocket reply")
    return json.loads(stream.read(length))


def serve(command):
    # Refuse an occupied port before starting so we never drive an existing host.
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(ADDRESS)
    with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=sys.stderr) as host:
        try:
            for _ in range(100):
                if host.poll() is not None:
                    raise RuntimeError("pcale-host exited")
                try:
                    sock = socket.create_connection(ADDRESS, timeout=8)
                    break
                except ConnectionRefusedError:
                    time.sleep(.05)
            else:
                raise RuntimeError("pcale-host startup timed out")
            with sock, sock.makefile("rb") as stream:
                upgrade(sock, stream)
                print("ready", flush=True)
                for line in sys.stdin.buffer:
                    print(json.dumps(exchange(sock, stream, line.strip())), flush=True)
        finally:
            host.terminate()
            try:
                host.wait(timeout=5)
            except subprocess.TimeoutExpired:
                host.kill()
                raise


class Station:
    def __init__(self, host, directory, dry):
        self.host = host
        self.directory = directory
        self.dry = dry
        self.pending = False
        self.ssh = ["ssh", "-oBatchMode=yes", "-oConnectTimeout=8", host]

    def run(self, *args):
        if self.dry:
            print(shlex.join(args))
        else:
            subprocess.run(args, check=True, timeout=45)

    @contextlib.contextmanager
    def connected(self, config):
        d = self.directory
        self.run(*self.ssh, f"mkdir -m 700 {d}")
        try:
            self.run(*self.ssh, f"mkdir {d}/screen")
            self.run("scp", "-B", str(config), f"{self.host}:{d}/station.conf")
            self.run("scp", "-B", "build/host/pcale-host", "scripts/p4.py", f"{self.host}:{d}/")
            self.run("scp", "-B", "screen/index.html", "screen/screen.css", "screen/core.js",
                     "screen/screen.js", f"{self.host}:{d}/screen/")
            start = (f'cd {d} && printf "\\nlink = controller\\n" >> station.conf && '
                     "exec python3 p4.py --serve nice -n 19 ./pcale-host "
                     "--port 4111 --station station.conf --screen-dir screen")
            if self.dry:
                self.run(*self.ssh, start)
                yield self
                print(f"{self.host}: close stdin, stop pcale-host")
            else:
                with subprocess.Popen([*self.ssh, start], stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE, text=True) as self.process:
                    try:
                        if self.read(20).strip() != "ready":
                            raise RuntimeError(f"{self.host} startup failed")
                        yield self
                    finally:
                        self.process.stdin.close()
                        try:
                            if self.process.wait(timeout=12):
                                raise RuntimeError(f"{self.host} client exited with error")
                        except subprocess.TimeoutExpired:
                            self.process.kill()
                            raise
        finally:
            self.run(*self.ssh, f"rm -rf -- {d}")

    def read(self, timeout):
        if not select.select([self.process.stdout], [], [], timeout)[0]:
            raise TimeoutError(f"{self.host} client timeout")
        return self.process.stdout.readline()

    def ask(self, cmd, **fields):
        data = json.dumps(dict(cmd=cmd, **fields), separators=(",", ":"))
        if self.dry:
            print(f"{self.host} WS {data}")
            return {}
        # Drain an interrupted poll before reading the release/EMCON response.
        if self.pending:
            self.read(10)
        print(data, file=self.process.stdin, flush=True)
        self.pending = True
        line = self.read(10)
        self.pending = False
        reply = json.loads(line)
        if not reply.get("ok"):
            raise RuntimeError(f"{self.host} {cmd} refused: " + reply.get("error", "unknown"))
        return reply


ACTIVE_STATES = ("waiting", "calling", "linked")


def monitor(caller, answerer, claim, args, baseline, report, last):
    start = time.monotonic()
    linked = heard = False
    if args.dry_run:
        print("Poll once per second for up to 60 s, stopping each poll on success")
    for i in range(60):
        if not args.dry_run:
            time.sleep(max(0, start + i - time.monotonic()))
            if time.monotonic() >= start + 60:
                break
        for call in caller.ask("ale_calls").get("calls", []):
            if call["claim"] != claim:
                continue
            state = call["state"]
            why = call.get("why") or ""
            last.update(state=state, why=why, at=call.get("at"))
            if state == "linked" and not linked:
                linked = True
                report("linked")
            elif state not in ACTIVE_STATES:
                raise RuntimeError(f"claim {state}" + (f": {why}" if why else ""))
        if answerer is not None and not heard:
            for row in answerer.ask("word_feed").get("transmissions", []):
                if (row["start"] not in baseline and args.address in row["called"]
                        and row.get("kind", "call") == "call"
                        and row["channel"] == args.channel and row.get("service") in (None, "", args.service)
                        and (not args.amd or args.amd in row["amd"])):
                    heard = True
                    report("answerer received call" + (" and AMD" if args.amd else ""))
                    break
        if args.dry_run or (linked and (answerer is None or heard)):
            return
    if answerer is None:
        raise TimeoutError(f"poll timeout (linked={linked})")
    raise TimeoutError(f"poll timeout (linked={linked}, heard={heard})")


def release(caller, claim, dry_run, report, state="unknown"):
    try:
        reply = caller.ask("ale_call_release", claim=claim)
    except RuntimeError as exc:
        if "not held" not in str(exc):
            raise
        report(f"already ended ({exc})")
        return
    if reply.get("released", dry_run):
        report("released")
        return
    why = (reply.get("why") or "").strip()
    if reply.get("released") is not False or not why:
        raise RuntimeError("claim not released")
    report(f"release pending: {why}")
    start = time.monotonic()
    # Bound the wait even if a station stalls during a poll.
    signal.alarm(20)
    try:
        for second in range(1, 21):
            time.sleep(max(0, start + second - time.monotonic()))
            for call in caller.ask("ale_calls").get("calls", []):
                if call["claim"] != claim:
                    continue
                state = call["state"]
                if state not in ACTIVE_STATES:
                    elapsed = round(time.monotonic() - start)
                    report(f"released (ended after {elapsed} s)")
                    return
    except InterruptedError as exc:
        if str(exc) != "SIGALRM":
            raise
    finally:
        signal.alarm(0)
    raise TimeoutError(f"claim still {state} 20 s after release")


def exercise(caller, answerer, args, report):
    claim = failure = None
    last = {}
    try:
        baseline = set()
        if answerer is not None:
            baseline = {row["start"] for row in answerer.ask("word_feed").get("transmissions", [])}
        if caller.ask("emcon", on="off").get("emcon", not args.dry_run) is not False:
            raise RuntimeError("EMCON still on")
        fields = dict(service=args.service, to=args.address, channel=args.channel)
        if args.amd:
            fields["amd"] = args.amd
        prepared = caller.ask("ale_call_prepare", **fields)
        if not args.dry_run:
            if any(prepared["confirm"][k] != fields[k] for k in ("service", "to", "channel")):
                raise RuntimeError("prepared call mismatch")
            time.sleep(.55)
        result = caller.ask("ale_call_confirm", prepare_id="<prepare_id>" if args.dry_run
                            else prepared["prepare_id"], confirm="Y")
        claim = "<claim>" if args.dry_run else result["claim"]
        if not claim:
            raise RuntimeError("missing claim")
        report("confirmed")
        if not args.dry_run:
            signal.alarm(60)
        try:
            monitor(caller, answerer, claim, args, baseline, report, last)
        finally:
            signal.alarm(0)
            if last:
                report("last call " + json.dumps(last))
    except (Exception, KeyboardInterrupt) as exc:
        failure = exc
    finally:
        try:
            if claim and (not last or last["state"] in ACTIVE_STATES):
                release(caller, claim, args.dry_run, report, last.get("state", "unknown"))
        except (Exception, KeyboardInterrupt) as exc:
            if failure is None:
                failure = exc
            else:
                report(f"release error: {exc}")
        finally:
            try:
                if not caller.ask("emcon", on="on").get("emcon", args.dry_run):
                    raise RuntimeError("EMCON restoration failed")
                report("EMCON on")
            except (Exception, KeyboardInterrupt) as exc:
                if failure is None:
                    failure = exc
                else:
                    report(f"EMCON error: {exc}")
    if failure is not None:
        raise failure


def main():
    parser = argparse.ArgumentParser(prog="p4-two-station.sh", description="Dummy loads only")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--rlsu", action="store_true",
                        help="check only the caller for a fixed-channel 3G call (no AMD)")
    for role in ("caller", "answerer"):
        parser.add_argument("--station-file-" + role, type=Path, required=True)
    for name in ("caller", "answerer", "service", "address", "channel"):
        parser.add_argument(name)
    parser.add_argument("amd", nargs="?")
    args = parser.parse_args()
    if args.rlsu and args.amd is not None:
        parser.error("--rlsu does not support AMD")
    for host in (args.caller, args.answerer):
        if not re.fullmatch(r"[\w][\w.@-]*", host):
            parser.error("use an SSH host name or alias")
    if args.caller == args.answerer:
        parser.error("two distinct hosts required")
    args.station_file_caller = args.station_file_caller.absolute()
    args.station_file_answerer = args.station_file_answerer.absolute()
    os.chdir(ROOT)
    directory = time.strftime("pcale-p4-%Y%m%d-%H%M%S", time.gmtime())
    caller = Station(args.caller, directory, args.dry_run)
    start = time.monotonic()
    events = []

    def report(event):
        events.append(f"{time.monotonic() - start:.2f}s {event}")

    if args.rlsu:
        report("answerer not checked (RLSU, greybeard-ale #240)")
        peer = contextlib.nullcontext()
    else:
        peer = Station(args.answerer, directory, args.dry_run).connected(args.station_file_answerer)
    failure = None
    try:
        with caller.connected(args.station_file_caller), peer as answerer:
            report("ready")
            try:
                exercise(caller, answerer, args, report)
            except (Exception, KeyboardInterrupt) as exc:
                failure = exc
    except (Exception, KeyboardInterrupt) as exc:
        if failure is None:
            failure = exc
        else:
            report(f"teardown error: {exc}")
    report("PASS" if failure is None else f"FAIL {failure}")
    if not args.dry_run:
        print(" | ".join(events))
    return int(failure is not None)


def interrupt(signum, frame):
    raise InterruptedError(signal.Signals(signum).name)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGALRM, interrupt)
    if sys.argv[1:2] == ["--serve"]:
        serve(sys.argv[2:])
    else:
        sys.exit(main())
