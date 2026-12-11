#!/usr/bin/env python3
"""Drive the Ink feasibility spike through a real pseudo-terminal.

Verifies the behaviours required by migration task 1.4:
alternate-screen entry/exit, keyboard navigation, resize, streamed output,
async cancellation, and terminal restoration on both normal exit and SIGTERM.

Usage: python3 spike/pty-check.py
Exit status: 0 when every check passes, 1 otherwise.
"""

from __future__ import annotations

import fcntl
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SPIKE = os.path.join(HERE, "ink-spike.mjs")
NODE = os.environ.get("NODE", "node")

ALT_ON = b"\x1b[?1049h"
ALT_OFF = b"\x1b[?1049l"
CURSOR_SHOW = b"\x1b[?25h"


def set_size(fd: int, columns: int, rows: int) -> None:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


class Session:
    def __init__(self, columns: int = 100, rows: int = 30) -> None:
        self.master, self.slave = pty.openpty()
        set_size(self.slave, columns, rows)
        self.before = termios.tcgetattr(self.slave)
        self.buffer = bytearray()

        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        env.pop("CLASHTUI_CONFIG_DIR", None)

        def preexec() -> None:
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        self.proc = subprocess.Popen(
            [NODE, SPIKE],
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

    def wait_for(self, text: bytes, timeout: float = 8.0) -> bool:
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


CHECKS: list[tuple[str, bool]] = []


def check(name: str, ok: bool) -> None:
    CHECKS.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name)


def stable_termios(attrs: list) -> tuple:
    # iflag, oflag, cflag, lflag + the two control characters raw mode touches.
    return (attrs[0], attrs[1], attrs[2], attrs[3], attrs[6][termios.VMIN], attrs[6][termios.VTIME])


def failed_output(session: Session) -> None:
    tail = bytes(session.buffer[-4000:]).decode("utf-8", "replace")
    print("--- PTY output tail ---")
    print(tail)
    print("-----------------------")


def exercise_normal_exit() -> bool:
    session = Session()
    try:
        check("alternate screen is entered", session.wait_for(ALT_ON))
        check("initial frame renders", session.wait_for(b"PAGE:status"))
        session.pump(0.4)
        check("streamed logs arrive", session.wait_for(b"LOG:line-2"))

        session.send("2")
        check("number key switches page", session.wait_for(b"PAGE:proxies"))

        session.send("\x1b[C")
        check("arrow key switches page", session.wait_for(b"PAGE:logs"))

        session.send("j")
        check("cursor key moves selection", session.wait_for(b"CURSOR:1"))

        session.resize(120, 40)
        check("resize is rendered", session.wait_for(b"SIZE:120x40"))

        session.send("c")
        check("async task starts", session.wait_for(b"TASK:running"))

        session.send("x")
        check("async task cancels", session.wait_for(b"TASK:cancelled"))

        session.send("q")
        status = session.wait_exit()
        session.pump(0.3)
        check("normal exit restores the alternate screen", ALT_OFF in session.buffer)
        check("normal exit shows the cursor", CURSOR_SHOW in session.buffer)
        check("normal exit status is 0", status == 0)
        check(
            "normal exit restores terminal modes",
            stable_termios(termios.tcgetattr(session.slave)) == stable_termios(session.before),
        )
        if any(not ok for _, ok in CHECKS):
            failed_output(session)
        return all(ok for _, ok in CHECKS)
    finally:
        session.close()


def exercise_sigterm() -> bool:
    session = Session()
    try:
        ok = True
        ok &= session.wait_for(b"PAGE:status")
        os.kill(session.proc.pid, signal.SIGTERM)
        status = session.wait_exit()
        session.pump(0.3)
        check("SIGTERM restores the alternate screen", ALT_OFF in session.buffer)
        check("SIGTERM shows the cursor", CURSOR_SHOW in session.buffer)
        check("SIGTERM exits with 143", status == 143)
        check(
            "SIGTERM restores terminal modes",
            stable_termios(termios.tcgetattr(session.slave)) == stable_termios(session.before),
        )
        if not ok or any(not passed for _, passed in CHECKS):
            failed_output(session)
        return ok and all(passed for _, passed in CHECKS)
    finally:
        session.close()


if __name__ == "__main__":
    normal = exercise_normal_exit()
    term = exercise_sigterm()
    passed = all(ok for _, ok in CHECKS)
    print()
    print(f"{sum(1 for _, ok in CHECKS if ok)}/{len(CHECKS)} checks passed")
    sys.exit(0 if passed and normal and term else 1)
