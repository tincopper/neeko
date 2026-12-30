"""Rust 单元测试里禁止真实时钟等待（`sleep` / `recv_timeout` / `timeout` 包等待）。

## 第一性原理（为什么需要它）

`std::thread::sleep` / `tokio::time::sleep` / `recv_timeout` / `tokio::time::timeout`
把「异步副作用何时落地」交给**墙钟**：

- 它是**采样**，不是证明。`timeout(200ms, rx.recv())` 只能证明「200ms 内到了」，
  证明不了「逻辑正确」；超时阈值一旦小于 CI 的调度抖动就假红。
- 它让用例随机器负载假红。全量并发跑时，`sleep(50ms)` 之后的后台任务可能还没跑完。
- 它把测试时长绑在常量上。本仓实测单测里约 294 处等待，多数是 5–300ms；
  并发下墙钟被拉长，CI 的 `backend-test` 三平台各付一遍。

确定性的替代只有三类：

1. **直接调事件处理函数**：把「收到事件后怎么处理」抽成纯函数 / 同步方法，用例喂事件、断言结果
   —— 这正是「只测收到事件怎么处理里面的逻辑」；
2. **可控时钟**：`#[tokio::test(start_paused = true)]` + `tokio::time::advance(...)`
   （`tokio` 的 `test-util` feature 已在 dev-dependencies 启用）；
3. **可控通道**：`tokio::sync::oneshot` / `mpsc` 由用例自己 `send`，不靠超时收敛。

## 判据（A1）

只扫**测试区域**：`#[cfg(test)]` 标注的项（花括号配对）、`src-tauri/tests/` 下的
集成测试文件（整文件即测试），以及**外置测试模块文件**（`tests.rs` / `*_tests.rs` /
`*/tests/*.rs` / `testing.rs` —— 它们由 `#[cfg(test)] mod x;` 引入，文件自身不带标注）。
区域内出现下列形态即计入：

- `std::thread::sleep(` / `thread::sleep(` / 裸 `sleep(Duration…)`
- `tokio::time::sleep(`
- `.recv_timeout(` / `.wait_timeout(` / `park_timeout(`
- `tokio::time::timeout(`

放行：

- 带 `// @wall-clock-ok` 注解的行（逃生舱，仅用于「定时器本身就是被测行为」的场景）；
- 标识符定义（`fn wait_timeout(`）与方法名 `clamp_wait_timeout(` —— 前者没有 `.` 前缀，
  后者是纯函数，不是等待。

## ratchet（存量还债）

一次性全量硬门禁会立刻红，所以采用与 `check_component_size` 同款 ratchet：

- 未登记在基线的文件：出现**任何**等待即违规（新债止步）；
- 已登记在基线的文件：只允许**缩小**（`> 基线值` 即违规）；
- 基线台账缺失 / 不可解析 → 护栏失效（退出码 2），不是代码违规。

基线由本护栏的 `scan_source` 一次性生成（**禁手抄**）：

```bash
PYTHONPATH=tools python3 - <<'EOF'
import json, pathlib
from guards.checks import check_rust_test_wall_clock_waits as g
from guards.core.contract import Context
root = pathlib.Path(".")
ctx = Context(repo_root=root)
baseline = {}
for scope in g.SCOPES:
    for p in ctx.glob(scope):
        rel = ctx.rel(p)
        n, _ = g.scan_source(p.read_text(encoding="utf-8"), whole_file=rel.startswith("src-tauri/tests/"))
        if n:
            baseline[rel] = n
json.dump({"note": "…", "baseline": dict(sorted(baseline.items()))},
          open("tools/guards/ledger/rust_test_wall_clock.json", "w"),
          ensure_ascii=False, indent=2)
EOF
```
"""
from __future__ import annotations

import bisect
import re

from guards.core.contract import Context, Finding, Guard, GuardResult
from guards.core.ledger import LedgerError, load_ledger

SCOPES = ("src-tauri/src/**/*.rs", "src-tauri/tests/**/*.rs")

# 逃生舱：仅放行「定时器本身就是被测行为」的场景。
ESCAPE_HATCH = "@wall-clock-ok"

# 真实时钟等待的形态。顺序无所谓（每行只计一次，先命中先算）。
WAIT_RES = (
    re.compile(r"\bstd::thread::sleep\s*\("),
    re.compile(r"\bthread::sleep\s*\("),
    re.compile(r"\btokio::time::sleep\s*\("),
    # 裸 `sleep(Duration…)`（`use std::thread::sleep;` 之后）；负向前瞻排除 `::sleep`。
    re.compile(r"(?<![\w:])sleep\s*\(\s*(?:std::time::|tokio::time::)?Duration"),
    re.compile(r"\.recv_timeout\s*\("),
    re.compile(r"\.wait_timeout\s*\("),
    re.compile(r"\bpark_timeout\s*\("),
    re.compile(r"\btokio::time::timeout\s*\("),
)

CFG_TEST_RE = re.compile(r"#\[\s*cfg\s*\([^\]]*\btest\b")


def _skip_string(text: str, i: int) -> int:
    """`i` 指向开引号；返回闭引号之后的位置。只处理普通字符串（raw string 罕见且不影响括号）。"""
    quote = text[i]
    i += 1
    n = len(text)
    while i < n:
        if text[i] == "\\":
            i += 2
            continue
        if text[i] == quote:
            return i + 1
        i += 1
    return i


def _match_brace(text: str, open_idx: int) -> int:
    """返回与 `open_idx` 处 `{` 配对的 `}` 下标；不配对返回 -1。跳过字符串与注释。"""
    depth = 0
    i = open_idx
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == '"':
            i = _skip_string(text, i)
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            nl = text.find("\n", i)
            i = n if nl < 0 else nl
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            end = text.find("*/", i + 2)
            i = n if end < 0 else end + 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _line_starts(text: str) -> list[int]:
    starts = [0]
    for i, ch in enumerate(text):
        if ch == "\n":
            starts.append(i + 1)
    return starts


def _region_line_ranges(text: str, whole_file: bool) -> list[tuple[int, int]]:
    """测试区域的 (起始行, 结束行)，0 基、闭区间。"""
    starts = _line_starts(text)
    if whole_file:
        return [(0, max(0, len(starts) - 1))]
    ranges: list[tuple[int, int]] = []
    for match in CFG_TEST_RE.finditer(text):
        open_idx = text.find("{", match.end())
        if open_idx < 0:
            continue
        semi = text.find(";", match.end())
        if 0 <= semi < open_idx:
            continue  # `#[cfg(test)] mod tests;`（外部模块）—— 不在本文件内
        end = _match_brace(text, open_idx)
        if end < 0:
            end = len(text) - 1
        ranges.append(
            (
                bisect.bisect_right(starts, match.start()) - 1,
                bisect.bisect_right(starts, end) - 1,
            )
        )
    return ranges


def _is_test_file(rel: str) -> bool:
    """外置测试模块 / 集成测试文件：整文件即测试区域。

    由 `#[cfg(test)] mod x;` 引入的 `tests.rs` / `*_tests.rs` 与 `*/tests/*.rs`
    在**文件自身**不带 `#[cfg(test)]`，只靠调用方属性门控 —— 不整文件纳入就会漏扫。
    `testing.rs` 是 `#[cfg(test)]`-only 的测试支撑（假适配器 / 事件记录器），其等待
    同样由用例间接付出，故一并纳入。
    """
    name = rel.rsplit("/", 1)[-1]
    return (
        rel.startswith("src-tauri/tests/")
        or name == "tests.rs"
        or name.endswith("_tests.rs")
        or "/tests/" in rel
        or name == "testing.rs"
    )


def _mask_comments(text: str) -> str:
    """把注释内容替换成空格（保留长度与换行 ⇒ 行号不变），并跳过字符串字面量。"""
    out = list(text)
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == '"':
            i = _skip_string(text, i)
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            while i < n and text[i] != "\n":
                out[i] = " "
                i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            out[i] = out[i + 1] = " "
            i += 2
            while i < n:
                if text[i] == "*" and i + 1 < n and text[i + 1] == "/":
                    out[i] = out[i + 1] = " "
                    i += 2
                    break
                if text[i] != "\n":
                    out[i] = " "
                i += 1
            continue
        i += 1
    return "".join(out)


def scan_source(text: str, whole_file: bool = False) -> tuple[int, list[int]]:
    """返回 (等待处数, 行号列表 1 基)。测试区域外与注释里的一律不计。"""
    raw_lines = text.splitlines()
    masked_lines = _mask_comments(text).splitlines()
    hits: list[int] = []
    for lo, hi in _region_line_ranges(text, whole_file):
        for idx in range(lo, min(hi, len(masked_lines) - 1) + 1):
            line = masked_lines[idx]
            if not any(rx.search(line) for rx in WAIT_RES):
                continue
            prev = raw_lines[idx - 1] if idx > 0 else ""
            if ESCAPE_HATCH in raw_lines[idx] or ESCAPE_HATCH in prev:
                continue
            hits.append(idx + 1)
    return len(hits), hits


def evaluate(
    counts: dict[str, int], details: dict[str, list[int]], baseline: dict[str, int]
) -> list[Finding]:
    """纯判据（便于单测直接喂记录）。ratchet：新文件不得有，旧文件只许缩小。"""
    findings: list[Finding] = []
    for rel, count in sorted(counts.items()):
        if count <= 0:
            continue
        if rel not in baseline:
            findings.append(
                Finding(
                    f"新增单测含 {count} 处真实时钟等待（行 {details.get(rel, [])}）"
                    " —— 新债止步。改成直接调事件处理函数 / start_paused + advance / 可控通道；"
                    f"确实要测等待本身时加 {ESCAPE_HATCH}",
                    rel,
                    details.get(rel, [0])[0],
                )
            )
        elif count > baseline[rel]:
            findings.append(
                Finding(
                    f"{count} 处真实时钟等待 > 基线 {baseline[rel]} 处（行 {details.get(rel, [])}）"
                    " —— ratchet 只许缩小（不得回涨）；还债后请下调基线值",
                    rel,
                    details.get(rel, [0])[0],
                )
            )
    return findings


def check(ctx: Context) -> GuardResult:
    try:
        ledger = load_ledger("rust_test_wall_clock", required_keys=("baseline",))
    except LedgerError as exc:
        return GuardResult.broken(str(exc))
    baseline = dict(ledger["baseline"])

    files = sorted({p for scope in SCOPES for p in ctx.glob(scope)})
    if not files:
        return GuardResult.broken("扫描集为空 —— 本护栏的 glob 口径已失效", scanned=0)

    counts: dict[str, int] = {}
    details: dict[str, list[int]] = {}
    for path in files:
        rel = ctx.rel(path)
        try:
            text = ctx.read(rel)
        except (OSError, UnicodeDecodeError):
            continue
        count, hits = scan_source(text, whole_file=_is_test_file(rel))
        if count:
            counts[rel] = count
            details[rel] = hits

    findings = evaluate(counts, details, baseline)
    metrics = (
        f"{len(files)} 个 .rs / 有等待文件 {len(counts)} / "
        f"等待 {sum(counts.values())} 处 / 违规 {len(findings)}"
    )
    if findings:
        return GuardResult.violated(len(files), findings, metrics=metrics)
    return GuardResult.passed(len(files), metrics=metrics)


GUARD = Guard(
    id="check_rust_test_wall_clock_waits",
    title="Rust 单测禁止真实时钟等待（ratchet：新债止步、旧债只许缩小）",
    scopes=SCOPES,
    docs=".trellis/spec/unit-test/backend-testing.md",
    ledger="rust_test_wall_clock",
    fix_hint=(
        "把「等事件」改成直接调事件处理函数 / 纯函数；把「等后台任务」改成 "
        "#[tokio::test(start_paused = true)] + tokio::time::advance；"
        "把通道等待改成用例自己 send。确实要测等待本身时加 // @wall-clock-ok。"
        "存量还债后下调 tools/guards/ledger/rust_test_wall_clock.json 的基线值。"
    ),
)
