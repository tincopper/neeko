"""发布版本号四处必须一致：package.json / tauri.conf.json / Cargo.toml / Cargo.lock。

背景（1.0.14 发布事故）：`scripts/release.mjs` 先写 Cargo.toml，再 `git add .`，然后 commit；
pre-commit 的 `cargo clippy` 在**暂存之后**才重新解析 manifest，把 Cargo.lock 里的 workspace
包版本刷成新版本 —— 锁文件于是每次发布都落在提交之外。那次修的是脚本时序（刷新 lock +
提交后断言工作树干净），本护栏管的是另一半：**四处版本本身漂移**。

为什么值得单独立一条：AGENTS.md 记着「版本标识符曾在三处滞后」的历史，而版本号是
README / 安装包 / 更新器 / Release 标题共同消费的事实。它一旦分叉，`pnpm build` 出包的
版本与 Cargo.lock 记录的 crate 版本就是两个数字，更新器比对的是前者、排查时看到的是后者。

判据刻意窄：只判「四处字符串是否相等」，不判语义（该发 patch 还是 minor 由人定）。
任一处解析不出来一律判**护栏失效**（ERROR）而不是通过 —— 解析口径失效伪装成合规，
是本仓库已经踩过两次的失效模式。
"""
from __future__ import annotations

import json
import re

from guards.core.contract import Context, Finding, Guard, GuardResult

PACKAGE_JSON = "package.json"
TAURI_CONF = "src-tauri/tauri.conf.json"
CARGO_TOML = "src-tauri/Cargo.toml"
CARGO_LOCK = "src-tauri/Cargo.lock"

RE_SECTION = re.compile(r"^\[.*\]$")
RE_TOML_VERSION = re.compile(r'^version\s*=\s*"([^"]+)"')
RE_TOML_NAME = re.compile(r'^name\s*=\s*"([^"]+)"')
RE_LOCK_BLOCK = re.compile(r"^\[\[package\]\]$", re.MULTILINE)
RE_LOCK_NAME = re.compile(r'^name\s*=\s*"([^"]+)"', re.MULTILINE)
RE_LOCK_VERSION = re.compile(r'^version\s*=\s*"([^"]+)"', re.MULTILINE)

GUARD = Guard(
    id="check_version_consistency",
    title="发布版本号在 package.json / tauri.conf.json / Cargo.toml / Cargo.lock 四处一致",
    scopes=(PACKAGE_JSON, TAURI_CONF, CARGO_TOML, CARGO_LOCK),
    docs="CONTRIBUTING.md",
    fix_hint=(
        "版本只走 `pnpm release <version>`：它同步四处并刷新 Cargo.lock。"
        "手工改一处必然漏 —— 尤其 Cargo.lock 由 cargo 维护，改 Cargo.toml 不会连带它"
    ),
)


class _ParseError(Exception):
    """读不到版本号 —— 护栏口径失效，不是代码违规。"""


def read(ctx: Context, rel: str) -> str:
    path = ctx.path(rel)
    if not path.is_file():
        raise _ParseError(f"缺少 {rel}（版本号的来源之一消失了）")
    return path.read_text(encoding="utf-8")


def json_version(text: str, rel: str) -> str:
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise _ParseError(f"{rel} 不是合法 JSON：{exc}") from exc
    version = data.get("version") if isinstance(data, dict) else None
    if not isinstance(version, str) or not version:
        raise _ParseError(f"{rel} 里没有可用的 version 字段")
    return version


def package_section(text: str) -> list:
    """`[package]` 段的正文行 —— 只认这个段，`[package.metadata.*]` 之类不算。"""
    body, inside = [], False
    for line in text.splitlines():
        stripped = line.strip()
        if RE_SECTION.match(stripped):
            inside = stripped == "[package]"
            continue
        if inside:
            body.append(stripped)
    return body


def crate_name(text: str) -> str:
    for line in package_section(text):
        match = RE_TOML_NAME.match(line)
        if match:
            return match.group(1)
    raise _ParseError(f"{CARGO_TOML} 的 [package] 段里没有 name")


def toml_version(text: str) -> str:
    for line in package_section(text):
        match = RE_TOML_VERSION.match(line)
        if match:
            return match.group(1)
    raise _ParseError(f"{CARGO_TOML} 的 [package] 段里没有 version")


def lock_version(text: str, crate: str) -> str:
    """按 `[[package]]` 切块，只取 name 与 crate 完全相等的那个块。"""
    blocks = RE_LOCK_BLOCK.split(text)[1:]
    if not blocks:
        raise _ParseError(f"{CARGO_LOCK} 里一个 [[package]] 块都没解析到（lock 格式变了？）")
    for block in blocks:
        name = RE_LOCK_NAME.search(block)
        if not name or name.group(1) != crate:
            continue
        version = RE_LOCK_VERSION.search(block)
        if not version:
            raise _ParseError(f"{CARGO_LOCK} 的 {crate} 块里没有 version")
        return version.group(1)
    raise _ParseError(f"{CARGO_LOCK} 里找不到 workspace 包 {crate} 的条目")


def check(ctx: Context) -> GuardResult:
    try:
        cargo_toml = read(ctx, CARGO_TOML)
        versions = {
            PACKAGE_JSON: json_version(read(ctx, PACKAGE_JSON), PACKAGE_JSON),
            TAURI_CONF: json_version(read(ctx, TAURI_CONF), TAURI_CONF),
            CARGO_TOML: toml_version(cargo_toml),
            CARGO_LOCK: lock_version(read(ctx, CARGO_LOCK), crate_name(cargo_toml)),
        }
    except _ParseError as exc:
        return GuardResult.broken(str(exc))

    reference = versions[PACKAGE_JSON]
    findings = [
        Finding(
            f"版本 {version} 与 {PACKAGE_JSON} 的 {reference} 不一致 —— 四处版本必须同源",
            file=rel,
        )
        for rel, version in versions.items()
        if version != reference
    ]
    metrics = " ".join(f"{rel.rsplit('/', 1)[-1]}={v}" for rel, v in versions.items())
    if findings:
        return GuardResult.violated(len(versions), findings, metrics=metrics)
    return GuardResult.passed(len(versions), metrics=metrics)


if __name__ == "__main__":  # pragma: no cover - 便于手工试跑
    import pathlib

    print(check(Context(repo_root=pathlib.Path(__file__).resolve().parents[3])).verdict)
