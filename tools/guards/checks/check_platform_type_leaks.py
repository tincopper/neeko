"""平台专属「类型」（`std::os::*`）不得出现在它不存在的平台上。

## 第一性原理

`std::os::fd` / `std::os::unix` / `std::os::windows` 是**只在对应平台上存在**的模块路径：
在 Linux 上写 `std::os::windows::io::RawHandle`，或反过来在 Windows 上写 `std::os::fd::RawFd`，
得到的不是"未使用"警告，而是 `error[E0432]: unresolved import` —— 构建直接失败。
判据因此不是「有没有用到」，而是**「这行代码在哪些平台上会被编译」与「这个路径在哪些平台上
存在」的集合包含关系**：

```
该行存活平台 ⊆ 该路径可用平台   ⇒ 合法
否则                            ⇒ 你在给一个不存在的模块写代码
```

## 两代事故（同一形状，换了个平台）

- 2026-12：`terminal/services.rs` 的签名里写了 `Option<std::os::fd::RawFd>`、
  `platform/foreground/default.rs`（**非 Unix 的 stub 自己**）顶层 `use std::os::fd::RawFd`
  ⇒ macOS / Linux 全绿，Windows 三处 `E0432`。当时的"修法"是
  `#[cfg_attr(not(unix), allow(unused_variables))]` —— 它只压警告，类型照样解析失败。
- 同族：`std::os::windows::…` 写在没有 `#[cfg(windows)]` 的通用文件里，Linux/macOS 红。

两者都是**不在目标平台就看不见**的失败域：本机 clippy 全绿，只有 CI 的三平台矩阵会红，
而 CI 一轮就是几十分钟。本护栏让它在任何一台机器上（纯文本分析）立刻可见。

## 判据

对 `src-tauri/src/**/*.rs` 的每个 `std::os::{fd,unix,windows}` 引用：

1. **该行存活平台** = 所在文件的模块挂载门控 ∩ 该行所在 `#[cfg]` 门控
   （`rust_cfg.alive_platforms`，解析不了按全平台算 —— 保守方向，宁可少报）；
2. **可用平台** = 本文件 [`AVAILABILITY`] 表（std 的公共事实，不是我们的策略）；
3. 存活平台不是可用平台的子集 ⇒ 违规。

文件挂载门控由**父模块的声明**推出（`#[cfg(windows)] mod job_object;` ⇒ 该文件只在 Windows
上编译）。这正是 spec 里「平台专属独立模块（`job_object` / `wsl`）等效于 `platform/<theme>/`」
那条豁免的机器形态 —— 不靠名单，靠事实。

## 为什么 `default.rs` 也会被抓

`platform/<theme>/default.rs` 的挂载门控是 `#[cfg(not(unix))]`（= Windows），但它**代表
所有非目标平台**：往里写 Unix 路径正是本护栏要拦的那一类。上例中的真实事故就是这样发生的。

## 边界（如实声明）

- 只认 `std::os::` 前缀：`libc::` 在 Windows 上有自己的绑定（不是缺失模块），`nix` 同理，
  都不在口径内；
- 走 `#[path = "..."]` 声明的模块推不出父门控 ⇒ 按全平台算（保守）；
- 注释与字符串里的出现不算（`strip_noise` 先剥掉）—— 规则与它的解释必须能共存。
"""
from __future__ import annotations

import re

from guards.core.contract import Context, Finding, Guard, GuardResult
from guards.core.rust_cfg import (
    ALL_PLATFORMS,
    alive_platforms,
    find_cfg_gated_ranges,
    is_platform_cfg,
    parse_gate,
    strip_noise,
)

SCOPE = "src-tauri/src/**/*.rs"

#: `std::os` 子模块的**可用平台**（std 的公共事实）。表驱动而不是分支：
#: 新增一个平台专属 std 模块只加一行。
AVAILABILITY = {
    "std::os::fd": frozenset({"linux", "macos"}),
    "std::os::unix": frozenset({"linux", "macos"}),
    "std::os::windows": frozenset({"windows"}),
}

MOD_DECL = r"^\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+{stem}\b"

GUARD = Guard(
    id="check_platform_type_leaks",
    title="平台专属 std::os 路径只能出现在它存在的平台上（按模块挂载门控 × 所在 cfg 求存活集合）",
    scopes=(SCOPE,),
    red_lines=(10,),
    docs=".trellis/spec/backend/quality-guidelines.md",
    fix_hint=(
        "把引用收进与之匹配的平台实现文件（`platform/<theme>/{unix,windows,...}.rs`，"
        "其 `mod` 声明已被平台 cfg 门控），或给该 item 加同条件的 `#[cfg(unix)]` / "
        "`#[cfg(windows)]`；通用文件与 `default.rs` 里改用平台层的不透明类型"
        "（如 `foreground::ProbeTarget`），不要把 fd / handle 写进签名"
    ),
)


def _mount_gate(lines: list, idx: int) -> frozenset:
    """`mod X;` 上方的**连续**属性里的平台 cfg 求交（挂载条件）。

    只吃紧邻的那一段属性：`has_cfg_gate` 那种「上 3 行内出现过就算」的宽松口径会把
    **上一个 item 的 cfg** 也算进来 —— 实测 `#[cfg(unix)] mod unix;` 紧接
    `#[cfg(not(unix))] mod default;` 时，两次求交得到空集，而空集是任何集合的子集 ⇒
    全部放行（静默假绿）。这里向上扫到第一个非属性 / 非空行为止。
    """
    gate = frozenset(ALL_PLATFORMS)
    back = idx - 1
    while back >= 0:
        line = lines[back].strip()
        if not line:
            back -= 1
            continue
        if not line.startswith("#["):
            break
        if is_platform_cfg(lines[back]):
            parsed = parse_gate(lines[back])
            gate = gate & (parsed if parsed is not None else ALL_PLATFORMS)
        back -= 1
    # 空集 = cfg 自相矛盾（真死代码）或解析异常：按全平台算，宁可少报也不假绿。
    return gate or frozenset(ALL_PLATFORMS)


class MountIndex:
    """文件 → 模块挂载的平台集合（父模块声明推导，带缓存）。"""

    def __init__(self, ctx: Context):
        self.ctx = ctx
        self.cache: dict = {}

    def of(self, rel: str) -> frozenset:
        if rel in self.cache:
            return self.cache[rel]
        mounts = self._derive(rel)
        self.cache[rel] = mounts
        return mounts

    def _derive(self, rel: str) -> frozenset:
        stem = rel.rsplit("/", 1)[-1][: -len(".rs")]
        folder = rel[: -len(stem) - len(".rs")]
        candidates = [f"{folder}mod.rs", f"{folder.rstrip('/')}.rs"]
        # 顶层模块（`src-tauri/src/foo.rs`）声明在 crate 根。
        if folder == "src-tauri/src/":
            candidates.append("src-tauri/src/lib.rs")

        decl = MOD_DECL.format(stem=re.escape(stem))
        for parent in candidates:
            if parent == rel or not self.ctx.path(parent).is_file():
                continue
            lines = self.ctx.read_tolerant(parent).splitlines()
            for idx, line in enumerate(lines):
                if not re.match(decl, strip_noise(line)):
                    continue
                return _mount_gate(lines, idx)
        # 推不出（`#[path]` 声明 / 在别处挂载）⇒ 按全平台算：保守方向，宁可少报。
        return frozenset(ALL_PLATFORMS)


def scan_file(ctx: Context, path, mounts: MountIndex) -> list:
    rel = ctx.rel(path)
    try:
        text = ctx.read_tolerant(rel)
    except OSError:
        return []

    lines = text.splitlines()
    noise_free = [strip_noise(line) for line in lines]
    if not any(token in line for token in AVAILABILITY for line in noise_free):
        # 快路径：绝大多数文件根本不含 `std::os::*`，不做 cfg 范围解析。
        return []

    ranges = find_cfg_gated_ranges(lines, noise_free)
    mount = mounts.of(rel)

    findings: list[Finding] = []
    for idx, code in enumerate(noise_free):
        for token, platforms in AVAILABILITY.items():
            if token not in code:
                continue
            alive = mount & alive_platforms(idx, ranges)
            if alive <= platforms:
                continue
            unreachable = ", ".join(sorted(alive - platforms))
            findings.append(
                Finding(
                    f"{token} 在 {unreachable} 上不存在（该行存活于 "
                    f"{', '.join(sorted(alive)) or '空'}）",
                    rel,
                    idx + 1,
                )
            )
    return findings


def check(ctx: Context) -> GuardResult:
    files = ctx.glob(SCOPE)
    mounts = MountIndex(ctx)
    findings: list[Finding] = []
    for rs_file in files:
        findings.extend(scan_file(ctx, rs_file, mounts))

    metrics = f"{len(files)} 个 .rs / {len(findings)} 处平台类型泄漏"
    if findings:
        return GuardResult.violated(len(files), findings, metrics=metrics)
    return GuardResult.passed(len(files), metrics=metrics)
