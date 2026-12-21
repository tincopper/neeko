#!/usr/bin/env python3
"""在隔离 PTY 中启动 opencode TUI，并按计划发送按键，收集输出。

仅用于 spike。环境变量与临时 HOME/XDG 由调用方准备；本脚本只负责 PTY 驱动与
输出落盘，不修改任何用户配置。
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time

ANSI_RE = re.compile(
    rb"\x1b\[[0-?]*[ -/]*[@-~]"
    rb"|\x1b\][^\x07]*(?:\x07|\x1b\\)"
    rb"|\x1b[()][A-Za-z0-9]"
    rb"|\x1b[=>]"
    rb"|\x1b[78]"
)


def strip_ansi(data: bytes) -> str:
    text = ANSI_RE.sub(b"", data).decode("utf-8", errors="replace")
    # 把光标定位/擦除控制化简成可读文本：只保留普通换行与文本。
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    # 去掉残留的其他 C0 控制字符（保留 \n \t）。
    return "".join(ch if ch in "\n\t" or ord(ch) >= 32 else "" for ch in text)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--bin", default="/Users/tomgs/.opencode/bin/opencode")
    parser.add_argument("--args", nargs=argparse.REMAINDER, default=["--standalone"])
    parser.add_argument("--cwd", required=True)
    parser.add_argument("--raw-out", required=True)
    parser.add_argument("--text-out", required=True)
    parser.add_argument("--steps", default="")
    parser.add_argument("--duration", type=float, default=8.0)
    parser.add_argument("--rows", type=int, default=45)
    parser.add_argument("--cols", type=int, default=140)
    parser.add_argument("--snapshots", default="")
    args = parser.parse_args()

    steps = []
    if args.steps:
        with open(args.steps, encoding="utf-8") as fh:
            steps = sorted(json.load(fh), key=lambda s: s.get("at", 0))
    snapshot_times = sorted(
        float(x) for x in args.snapshots.split(",") if x.strip()
    ) if args.snapshots else []

    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", args.rows, args.cols, 0, 0))

    env = os.environ.copy()
    env.setdefault("TERM", "xterm-256color")
    env.setdefault("COLORTERM", "truecolor")
    env.setdefault("LANG", "en_US.UTF-8")
    env.setdefault("LC_ALL", "en_US.UTF-8")
    env["OPENCODE_DISABLE_AUTOUPDATE"] = "1"
    env["OPENCODE_DISABLE_MODELS_FETCH"] = "1"

    argv = [args.bin, *args.args]
    proc = subprocess.Popen(
        argv,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        cwd=args.cwd,
        env=env,
        start_new_session=True,
        close_fds=True,
    )
    os.close(slave)

    start = time.monotonic()
    raw = bytearray()
    snapshots: dict[float, str] = {}
    pending_steps = list(steps)
    pending_snaps = list(snapshot_times)

    def drain(timeout: float) -> None:
        end = time.monotonic() + timeout
        while True:
            remain = end - time.monotonic()
            if remain <= 0:
                return
            try:
                r, _, _ = select.select([master], [], [], min(0.05, remain))
            except (OSError, ValueError):
                return
            if not r:
                if proc.poll() is not None:
                    return
                continue
            try:
                chunk = os.read(master, 65536)
            except OSError:
                return
            if not chunk:
                return
            raw.extend(chunk)

    exit_reason = "duration"
    while True:
        now = time.monotonic() - start
        while pending_steps and pending_steps[0].get("at", 0) <= now:
            step = pending_steps.pop(0)
            payload = (
                bytes.fromhex(step["send_hex"])
                if "send_hex" in step
                else step.get("send", "").encode("utf-8")
            )
            # 给终端一点时间处理前一步（TUI 事件处理需要）。
            try:
                os.write(master, payload)
            except OSError as exc:
                print(f"[step] write failed: {exc}", file=sys.stderr)
            label = step.get("label", "")
            print(f"[step {now:.2f}s] sent {len(payload)} bytes {label!r}", file=sys.stderr)
            drain(0.25)
        while pending_snaps and pending_snaps[0] <= now:
            ts = pending_snaps.pop(0)
            snapshots[ts] = strip_ansi(bytes(raw))
        if proc.poll() is not None:
            exit_reason = f"process_exit:{proc.returncode}"
            break
        if now >= args.duration:
            break
        drain(0.05)

    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline and proc.poll() is None:
            drain(0.05)
        if proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        try:
            proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            pass
    drain(0.2)
    try:
        os.close(master)
    except OSError:
        pass

    with open(args.raw_out, "wb") as fh:
        fh.write(bytes(raw))
    text = strip_ansi(bytes(raw))
    with open(args.text_out, "w", encoding="utf-8") as fh:
        fh.write(text)
    for ts, snap in snapshots.items():
        with open(f"{args.text_out}.{ts:.1f}s.txt", "w", encoding="utf-8") as fh:
            fh.write(snap)

    result = {
        "exit_reason": exit_reason,
        "returncode": proc.poll(),
        "raw_bytes": len(raw),
        "duration": round(time.monotonic() - start, 2),
        "argv": argv,
    }
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
