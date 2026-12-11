#!/usr/bin/env python3
"""PTY lifecycle + Status/Proxies regression (migration tasks 5.1–5.2)."""

from __future__ import annotations

import base64
import fcntl
import hashlib
import json
import os
import pty
import select
import re
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
CLI = os.environ.get("CLASHTUI_TEST_CLI") or os.path.join(
    HERE, "..", "dist", "cli.js"
)
NODE = os.environ.get("NODE", "node")

def cli_argv(*args: str) -> list[str]:
    if os.environ.get("CLASHTUI_TEST_CLI"):
        return [CLI, *args]
    return [NODE, CLI, *args]

ALT_ON = b"\x1b[?1049h"
ALT_OFF = b"\x1b[?1049l"
CURSOR_SHOW = b"\x1b[?25h"


class ApiHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args) -> None:
        return

    def send_json(self, value) -> None:
        body = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/version":
            self.send_json({"meta": True, "version": "v1.18.10"})
        elif self.path == "/configs":
            self.send_json({"mode": "Rule", "mixed_port": 7890})
        elif self.path == "/proxies":
            self.send_json(
                {
                    "proxies": {
                        "GLOBAL": {
                            "name": "GLOBAL",
                            "type": "Selector",
                            "all": ["Group", "node"],
                            "now": "node",
                        },
                        "Group": {
                            "name": "Group",
                            "type": "Selector",
                            "all": ["node"],
                            "now": "node",
                        },
                        "node": {
                            "name": "node",
                            "type": "Shadowsocks",
                            "tcp": True,
                            "udp": True,
                            "history": [{"delay": 42}],
                        },
                    }
                }
            )
        elif self.path == "/providers/proxies":
            self.send_json({"providers": {}})
        elif self.path == "/connections":
            self.send_json(
                {
                    "downloadTotal": 2048,
                    "uploadTotal": 1024,
                    "connections": [
                        {
                            "id": "conn-1",
                            "metadata": {
                                "network": "tcp",
                                "host": "example.com",
                                "destinationPort": "443",
                                "destinationIP": "93.184.216.34",
                                "remoteDestination": "",
                            },
                            "upload": 100,
                            "download": 200,
                            "start": "2026-01-01T00:00:00Z",
                            "chains": ["proxy"],
                            "rule": "MATCH",
                            "rulePayload": "",
                        }
                    ],
                }
            )
        elif self.path.startswith("/logs"):
            self.handle_logs()
        else:
            self.send_response(404)
            self.end_headers()

    def handle_logs(self) -> None:
        key = self.headers.get("Sec-WebSocket-Key", "")
        accept = base64.b64encode(
            hashlib.sha1(
                (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()
            ).digest()
        ).decode()
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", accept)
        self.end_headers()
        self.close_connection = False
        try:
            while not self.server.stop_event.is_set():
                payload = json.dumps(
                    {"type": "info", "payload": "fake stream line"}
                ).encode()
                frame = bytes([0x81, len(payload)]) + payload
                self.wfile.write(frame)
                self.wfile.flush()
                time.sleep(0.2)
        except (BrokenPipeError, ConnectionResetError, OSError):
            return

    def do_PUT(self) -> None:
        self.server.puts.append(self.path)
        self.send_response(204)
        self.end_headers()

    def do_PATCH(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        self.server.patches.append(self.rfile.read(length).decode("utf-8"))
        self.send_response(204)
        self.end_headers()

    def do_POST(self) -> None:
        self.send_response(204)
        self.end_headers()

    def do_DELETE(self) -> None:
        self.server.deletes.append(self.path)
        self.send_response(204)
        self.end_headers()


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address) -> None:
        return


def start_api() -> tuple[ThreadingHTTPServer, int]:
    server = QuietServer(("127.0.0.1", 0), ApiHandler)
    server.daemon_threads = True
    server.stop_event = threading.Event()
    server.puts = []
    server.deletes = []
    server.patches = []
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


def set_size(fd: int, columns: int, rows: int) -> None:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


MANAGED_FIXTURE = os.path.join(HERE, "fixtures", "managed-pty-app.mjs")


class Session:
    def __init__(self, columns: int = 100, rows: int = 30, api_enabled: bool = True) -> None:
        if api_enabled:
            self.api, port = start_api()
        else:
            self.api, port = None, 1
        self.root = tempfile.mkdtemp(prefix="clashtui-tui-pty-")
        self.controller = f"127.0.0.1:{port}"
        self.master, self.slave = pty.openpty()
        set_size(self.slave, columns, rows)
        self.before = termios.tcgetattr(self.slave)
        self.buffer = bytearray()

        # The tour must never inherit a production instance root, control socket
        # or proxy: an inherited CLASHTUI_INSTANCE would point the real daemon at
        # the user's live instance. Scrub them, then assert nothing leaked back in.
        inherited = [
            key
            for key in os.environ
            if key.startswith("CLASHTUI_")
            or key.lower() in {"http_proxy", "https_proxy", "all_proxy", "no_proxy"}
        ]
        env = dict(os.environ)
        for key in inherited:
            env.pop(key, None)
        env["TERM"] = "xterm-256color"
        env.pop("SHELL", None)
        leaked = sorted(
            key
            for key in env
            if key.startswith("CLASHTUI_")
            or key.lower() in {"http_proxy", "https_proxy", "all_proxy"}
        )
        if leaked:
            raise RuntimeError(f"tui-pty fixture: leaked {leaked}")
        fake_bin = os.path.join(self.root, "fake-bin")
        os.makedirs(fake_bin, exist_ok=True)
        with open(os.path.join(fake_bin, "systemctl"), "w", encoding="utf-8") as handle:
            handle.write("#!/bin/sh\nexit 3\n")
        os.chmod(os.path.join(fake_bin, "systemctl"), 0o755)
        env["PATH"] = fake_bin + os.pathsep + env.get("PATH", "")

        def preexec() -> None:
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        self.proc = subprocess.Popen(
            [NODE, MANAGED_FIXTURE, self.controller, "--inject-application"],
            stdin=self.slave,
            stdout=self.slave,
            stderr=self.slave,
            cwd=HERE,
            env=env,
            preexec_fn=preexec,
            close_fds=True,
        )

    def pump(self, seconds: float) -> None:
        end = time.time() + seconds
        while time.time() < end:
            ready, _, _ = select.select([self.master], [], [], 0.05)
            if not ready:
                continue
            try:
                chunk = os.read(self.master, 65536)
            except OSError:
                return
            if not chunk:
                return
            self.buffer.extend(chunk)

    def wait_for(self, text: bytes, timeout: float = 10.0) -> bool:
        end = time.time() + timeout
        while time.time() < end:
            if text in self.buffer:
                return True
            self.pump(0.05)
        return text in self.buffer

    def send(self, text: str) -> None:
        os.write(self.master, text.encode())

    def resize(self, columns: int, rows: int) -> None:
        set_size(self.slave, columns, rows)

    def wait_exit(self, timeout: float = 10.0) -> int | None:
        end = time.time() + timeout
        while time.time() < end:
            status = self.proc.poll()
            if status is not None:
                return status
            self.pump(0.05)
        return None

    def close(self) -> None:
        for fd in (self.master, self.slave):
            try:
                os.close(fd)
            except OSError:
                pass
        if self.api is not None:
            self.api.stop_event.set()
            self.api.shutdown()
            self.api.server_close()


CHECKS: list[tuple[str, bool]] = []


def check(name: str, ok: bool) -> None:
    CHECKS.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name)


def resize_check(session: Session, label: str, columns: int, rows: int) -> None:
    session.resize(columns, rows)
    check(
        f"{label} handles resize",
        session.wait_for(f"SIZE:{columns}x{rows}".encode()),
    )


def stable_termios(attrs: list) -> tuple:
    return (
        attrs[0],
        attrs[1],
        attrs[2],
        attrs[3],
        attrs[6][termios.VMIN],
        attrs[6][termios.VTIME],
    )


def tail(session: Session) -> None:
    print("--- PTY output tail ---")
    print(bytes(session.buffer[-8000:]).decode("utf-8", "replace"))
    print("-----------------------")


def managed_tui_check() -> bool:
    """End-to-end terminal contract of the shipped `clashtui` entry path.

    Unlike `app_tui_check`, which renders the app in-process, this drives the
    real CLI over a real daemon socket inside a PTY, so it is the only place
    that proves alternate-screen and raw-mode restoration on the path users
    actually take (spec: management-interface "Preserve monitoring and terminal
    behavior").
    """
    ok = True

    for label, api_enabled in (("live", True), ("offline", False)):
        session = Session(api_enabled=api_enabled)
        try:
            check(f"{label} entry enters the alternate screen", session.wait_for(ALT_ON))
            # A frame is only "painted" once real cell content arrives; an empty
            # or error-only buffer must not pass as a rendered overview.
            painted = False
            deadline = time.time() + 8.0
            while time.time() < deadline:
                session.pump(0.1)
                visible = bytes(
                    c for c in session.buffer if c >= 32 or c in (10, 13)
                )
                if len(visible) > 800:
                    painted = True
                    break
            check(f"{label} entry paints a first frame", painted)

            # There is no size marker in the shipped UI, so the observable
            # contract is that the shell repaints into the new geometry.
            before = len(session.buffer)
            session.resize(110, 32)
            session.pump(0.8)
            check(f"{label} entry repaints after resize", len(session.buffer) > before)
        finally:
            session.close()
        ok &= painted

    # `q` is the app's own quit binding.
    session = Session()
    try:
        session.wait_for(ALT_ON)
        session.send("q")
        status = session.wait_exit()
        session.pump(0.4)
        check("quit exits with 0", status == 0)
        check("quit leaves the alternate screen", ALT_OFF in session.buffer)
        check("quit shows the cursor", CURSOR_SHOW in session.buffer)
        clean = (
            session.proc.returncode == 0
            and stable_termios(termios.tcgetattr(session.slave))
            == stable_termios(session.before)
        )
        check("quit restores terminal modes", clean)
        ok &= status == 0 and clean
    finally:
        session.close()

    term = Session()
    try:
        term.wait_for(ALT_ON)
        os.killpg(os.getpgid(term.proc.pid), signal.SIGTERM)
        status = term.wait_exit()
        term.pump(0.4)
        check("SIGTERM exits with 143", status == 143)
        check("SIGTERM leaves the alternate screen", ALT_OFF in term.buffer)
        check("SIGTERM shows the cursor", CURSOR_SHOW in term.buffer)
        restored = (
            stable_termios(termios.tcgetattr(term.slave))
            == stable_termios(term.before)
        )
        check("SIGTERM restores terminal modes", restored)
        ok &= status == 143 and restored
    finally:
        term.close()

    return bool(ok)


class V2Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self) -> None:  # noqa: N802
        body = b'{"ok":true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        self.wfile.write(body)

    def log_message(self, *_args) -> None:
        return


def start_v2_api(port: int = 0) -> tuple[ThreadingHTTPServer, int]:
    server = ThreadingHTTPServer(("127.0.0.1", port), V2Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


def stop_v2_api(server: ThreadingHTTPServer) -> None:
    server.shutdown()
    server.server_close()


class V2Session:
    """PTY session for the v2 Ink fixture; the endpoint is isolated per test."""

    def __init__(self, columns: int = 120, rows: int = 36) -> None:
        self.api, port = start_v2_api()
        self.master, self.slave = pty.openpty()
        set_size(self.slave, columns, rows)
        self.before = termios.tcgetattr(self.slave)
        self.buffer = bytearray()
        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        env["CLASHTUI_V2_FIXTURE_API"] = f"http://127.0.0.1:{port}/"
        env.pop("SHELL", None)

        def preexec() -> None:
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        self.proc = subprocess.Popen(
            [NODE, os.path.join(HERE, "fixtures", "v2-tui-fixture.mjs")],
            stdin=self.slave,
            stdout=self.slave,
            stderr=self.slave,
            cwd=HERE,
            env=env,
            preexec_fn=preexec,
            close_fds=True,
        )

    def pump(self, seconds: float) -> None:
        end = time.time() + seconds
        while time.time() < end:
            ready, _, _ = select.select([self.master], [], [], 0.05)
            if not ready:
                continue
            try:
                chunk = os.read(self.master, 65536)
            except OSError:
                return
            if not chunk:
                return
            self.buffer.extend(chunk)

    def wait_for(self, text: bytes, timeout: float = 10.0) -> bool:
        end = time.time() + timeout
        while time.time() < end:
            if text in self.buffer:
                return True
            self.pump(0.05)
        return text in self.buffer

    def send(self, text: str) -> None:
        os.write(self.master, text.encode())

    def resize(self, columns: int, rows: int) -> None:
        set_size(self.slave, columns, rows)

    def wait_exit(self, timeout: float = 10.0) -> int | None:
        end = time.time() + timeout
        while time.time() < end:
            status = self.proc.poll()
            if status is not None:
                return status
            self.pump(0.05)
        return None

    def close(self) -> None:
        for fd in (self.master, self.slave):
            try:
                os.close(fd)
            except OSError:
                pass
        stop_v2_api(self.api)


def v2_tui_check() -> bool:
    session = V2Session()
    ok = True
    try:
        layout_ok = session.wait_for(b"FIXTURE SIZE:120x36")
        layout_ok &= session.wait_for(b"Profiles")
        for columns, rows in ((80, 24), (60, 18), (120, 36)):
            session.buffer.clear()
            session.resize(columns, rows)
            layout_ok &= session.wait_for(f"FIXTURE SIZE:{columns}x{rows}".encode(), 5.0)
        check("v2 three layouts render", layout_ok)
        ok &= layout_ok

        session.buffer.clear()
        session.send("j")
        focus_ok = session.wait_for(b"FOCUS:1", 3.0)
        session.send("k")
        focus_ok &= session.wait_for(b"FOCUS:0", 3.0)
        check("v2 dynamic list focus survives navigation", focus_ok)
        ok &= focus_ok

        session.buffer.clear()
        session.send("s")
        modal_ok = session.wait_for(b"MODAL:script", 3.0)
        modal_ok &= session.wait_for(b"DRAFT:script-draft", 3.0)
        session.send("xy")
        modal_ok &= session.wait_for(b"DRAFT:script-draftxy", 3.0)
        session.send("\x1b")
        modal_ok &= session.wait_for(b"MODAL:-", 3.0)
        modal_ok &= session.wait_for(b"DRAFT:script-draftxy", 1.0)
        check("v2 modal keeps its draft after Esc", modal_ok)
        ok &= modal_ok

        session.buffer.clear()
        session.send("r")
        shortcut_ok = session.wait_for(b"SHORTCUT:1", 3.0)
        session.buffer.clear()
        session.send("\x0b")
        searched = session.wait_for(b"SEARCH:", 3.0)
        session.send("ref")
        typed = session.wait_for(b"SEARCH:ref", 3.0)
        session.send("\x1b")
        session.pump(0.2)
        closed = session.wait_for(b"SEARCH:-", 3.0)
        shortcut_ok = shortcut_ok and searched and typed and closed
        check("v2 shortcuts and command search", shortcut_ok)
        ok &= shortcut_ok

        session.buffer.clear()
        stop_v2_api(session.api)
        reconnect_ok = session.wait_for(b"DAEMON:offline", 5.0)
        session.buffer.clear()
        session.api, port = start_v2_api(session.api.server_address[1])
        reconnect_ok &= session.wait_for(b"DAEMON:online", 5.0)
        check("v2 offline snapshot reconnects", reconnect_ok)
        ok &= reconnect_ok

        os.kill(session.proc.pid, signal.SIGINT)
        status = session.wait_exit()
        check("v2 SIGINT exits with 130", status == 130)
        ok &= status == 130
        session.pump(0.2)
        check("v2 SIGINT leaves the alternate screen", ALT_OFF in session.buffer)
        check("v2 SIGINT shows the cursor", CURSOR_SHOW in session.buffer)
        check(
            "v2 SIGINT restores terminal modes",
            stable_termios(termios.tcgetattr(session.slave))
            == stable_termios(session.before),
        )
    finally:
        session.close()

    term = V2Session(columns=80, rows=24)
    try:
        term.wait_for(b"FIXTURE SIZE:80x24")
        os.kill(term.proc.pid, signal.SIGTERM)
        status = term.wait_exit()
        check("v2 SIGTERM exits with 143", status == 143)
        ok &= status == 143
        term.pump(0.2)
        check("v2 SIGTERM leaves the alternate screen", ALT_OFF in term.buffer)
        check("v2 SIGTERM shows the cursor", CURSOR_SHOW in term.buffer)
        check(
            "v2 SIGTERM restores terminal modes",
            stable_termios(termios.tcgetattr(term.slave))
            == stable_termios(term.before),
        )
    finally:
        term.close()
    return bool(ok)



def app_tui_check() -> bool:
    """PTY behaviour of the redesigned production shell (task 7.3)."""
    ok = True
    fixture = os.path.join(HERE, "fixtures", "app-pty-fixture.mjs")

    def run(columns: int, rows: int, *, extra_env=None, keys=b"", loop: float = 0.4):
        master, slave = pty.openpty()
        set_size(slave, columns, rows)
        before = termios.tcgetattr(slave)
        buffer = bytearray()
        env = dict(os.environ)
        for key in list(env):
            if key.startswith("CLASHTUI_") or key.lower() in {
                "http_proxy",
                "https_proxy",
                "all_proxy",
                "no_proxy",
                "no_color",
            }:
                env.pop(key, None)
        env.update(
            {
                "TERM": "xterm-256color",
                "LANG": "C.UTF-8",
                "LC_ALL": "C.UTF-8",
                "TZ": "UTC",
            }
        )
        if extra_env:
            env.update(extra_env)

        def preexec() -> None:
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        proc = subprocess.Popen(
            [NODE, fixture],
            stdin=slave,
            stdout=slave,
            stderr=slave,
            cwd=HERE,
            env=env,
            preexec_fn=preexec,
            close_fds=True,
        )

        def pump(seconds: float) -> None:
            end = time.time() + seconds
            while time.time() < end:
                ready, _, _ = select.select([master], [], [], 0.05)
                if not ready:
                    continue
                try:
                    chunk = os.read(master, 65536)
                except OSError:
                    return
                if not chunk:
                    return
                buffer.extend(chunk)

        def wait_for(text: bytes, timeout: float = 8.0) -> bool:
            end = time.time() + timeout
            while time.time() < end:
                if text in buffer:
                    return True
                pump(0.05)
            return text in buffer

        def write(text: bytes) -> None:
            os.write(master, text)

        return {
            "buffer": buffer,
            "before": before,
            "proc": proc,
            "pump": pump,
            "wait_for": wait_for,
            "write": write,
            "master": master,
            "slave": slave,
            "size": (columns, rows),
            "close": lambda: (os.close(master), os.close(slave)),
        }

    # Three tiers plus a live resize.
    for columns, rows in [(120, 36), (80, 24), (60, 18)]:
        term = run(columns, rows)
        try:
            entered = term["wait_for"](ALT_ON)
            rendered = term["wait_for"]("总览".encode()) and term["wait_for"](
                "检测出口".encode()
            )
            check(f"app {columns}x{rows} renders the shell", entered and rendered)
            ok &= entered and rendered
        finally:
            term["pump"](0.1)
            os.kill(term["proc"].pid, signal.SIGTERM)
            term["proc"].wait(5)
            term["close"]()

    # The four pages added in section 4 paint their own Chinese layout at a
    # supported tier. One session, one key per page.
    term = run(80, 24)
    try:
        term["wait_for"]("总览".encode())
        for key, marker in [
            (b"4", "连接列表"),
            (b"5", "时间      级别"),
            (b"6", "活动 · 全部"),
            (b"7", "核心"),
        ]:
            term["write"](key)
            term["pump"](0.4)
            found = term["wait_for"](marker.encode(), 4.0)
            check(f"app page {key.decode()} paints {marker}", found)
            ok &= found
    finally:
        os.kill(term["proc"].pid, signal.SIGTERM)
        term["proc"].wait(5)
        term["close"]()

    term = run(100, 30)
    try:
        term["wait_for"]("总览".encode())
        set_size(term["slave"], 60, 18)
        os.kill(term["proc"].pid, signal.SIGWINCH)
        resized = term["wait_for"]("总览".encode(), 3.0)
        term["write"](b"2")
        term["pump"](0.3)
        resized &= "节点".encode() in term["buffer"]
        check("app resize keeps route and paints the selector", resized)
        ok &= resized
    finally:
        os.kill(term["proc"].pid, signal.SIGTERM)
        term["proc"].wait(5)
        term["close"]()

    # NO_COLOR: no SGR colour sequences in the whole session.
    term = run(80, 24, extra_env={"NO_COLOR": "1"})
    try:
        term["wait_for"]("总览".encode())
        term["pump"](0.3)
        raw = bytes(term["buffer"])
        coloured = re.search(rb"\x1b\[(3[0-79]|4[0-79]|9[0-9]|10[0-9])m", raw) is not None
        check("app NO_COLOR emits no colour SGR", not coloured)
        ok &= not coloured
    finally:
        os.kill(term["proc"].pid, signal.SIGTERM)
        term["proc"].wait(5)
        term["close"]()

    # Wide characters (CJK profile name) keep the frame intact.
    term = run(80, 24, extra_env={"CLASHTUI_FIXTURE_NAME": "东京机场"})
    try:
        cjk = term["wait_for"]("东京机场".encode("utf-8"), 6.0)
        actions = "检测出口".encode() in term["buffer"]
        check("app renders wide characters without losing the action bar", cjk and actions)
        ok &= cjk and actions
    finally:
        os.kill(term["proc"].pid, signal.SIGTERM)
        term["proc"].wait(5)
        term["close"]()

    # SIGINT / SIGTERM restore the alternate screen and terminal modes.
    for signal_number, expected in [(signal.SIGINT, 130), (signal.SIGTERM, 143)]:
        term = run(80, 24)
        try:
            term["wait_for"]("总览".encode())
            os.kill(term["proc"].pid, signal_number)
            status = term["proc"].wait(8)
            term["pump"](0.2)
            restored = (
                status == expected
                and ALT_OFF in term["buffer"]
                and CURSOR_SHOW in term["buffer"]
                and stable_termios(termios.tcgetattr(term["slave"]))
                == stable_termios(term["before"])
            )
            name = "SIGINT" if signal_number == signal.SIGINT else "SIGTERM"
            check(f"app {name} exits {expected} and restores the terminal", restored)
            ok &= restored
        finally:
            term["close"]()

    # Normal exit with q.
    term = run(80, 24)
    try:
        term["wait_for"]("总览".encode())
        term["write"](b"q")
        status = term["proc"].wait(8)
        term["pump"](0.2)
        clean = (
            status == 0
            and ALT_OFF in term["buffer"]
            and CURSOR_SHOW in term["buffer"]
            and stable_termios(termios.tcgetattr(term["slave"]))
            == stable_termios(term["before"])
        )
        check("app q exits cleanly and restores the terminal", clean)
        ok &= clean
    finally:
        term["close"]()

    return bool(ok)

if __name__ == "__main__":
    managed = managed_tui_check()
    v2 = v2_tui_check()
    app = app_tui_check()
    print()
    print(f"{sum(1 for _, ok in CHECKS if ok)}/{len(CHECKS)} checks passed")
    sys.exit(
        0
        if managed and v2 and app and all(ok for _, ok in CHECKS)
        else 1
    )
