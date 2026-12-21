#!/usr/bin/env python3
"""真机验收用 mock hook 接收端：独立端口接收模板 POST 并落 JSONL。

仅用于隔离环境验收（T5），不依赖 Neeko 后端；写入内容只落在 --root 目录下。
"""

from __future__ import annotations

import argparse
import json
import signal
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True)
    parser.add_argument("--token", default="accept-token-123")
    args = parser.parse_args()

    root = Path(args.root)
    root.mkdir(parents=True, exist_ok=True)
    posts = root / "posts.jsonl"

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            length = int(self.headers.get("content-length") or 0)
            raw = self.rfile.read(length)
            try:
                payload = json.loads(raw.decode("utf-8"))
            except Exception:
                payload = {"_raw": raw.decode("utf-8", errors="replace")}
            now = time.time()
            record = {
                "t": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(now))
                + f".{int((now % 1) * 1000):03d}Z",
                "path": self.path,
                "token_ok": self.headers.get("x-neeko-agent-hook-token") == args.token,
                "payload": payload,
            }
            with posts.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(record, ensure_ascii=False) + "\n")
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ok":true}')

        def log_message(self, fmt: str, *a: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    (root / "endpoint.env").write_text(
        f"NEEKO_AGENT_HOOK_PORT={port}\nNEEKO_AGENT_HOOK_TOKEN={args.token}\n",
        encoding="utf-8",
    )
    print(f"listening 127.0.0.1:{port} root={root}", flush=True)

    def stop(*_: object) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    server.serve_forever()


if __name__ == "__main__":
    main()
