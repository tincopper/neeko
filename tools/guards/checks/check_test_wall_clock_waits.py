"""测试里禁止用真实时钟等待结果（`new Promise(... setTimeout ...)`）。

## 第一性原理（为什么需要它）

`await new Promise((r) => setTimeout(r, N))` 把「异步副作用何时落地」交给**墙钟**：

- 它是**采样**，不是证明。`await sleep(700); expect(mock).not.toHaveBeenCalled()`
  只能证明「700ms 内没发生」，证明不了「不会发生」—— 第二次请求晚到 701ms 时用例照样绿。
- 它让用例随机器负载假红。全量并发跑时，`setTimeout(0)` 的重试可能被拖到断言之后
  （`useFileTreeSync` 竞态用例曾因此红两次，journal-8 记为 "wall-clock flake"）。
- 它把测试时长绑在常量上。本仓曾有一批 200ms / 320ms / 700ms 的用例，单轮多花数分钟。

确定性的替代只有三类：

1. **假定时器**：`vi.useFakeTimers()` + `runAllTimersAsync()` / `advanceTimersByTime()`；
2. **冲刷微任务**：`flushMicrotasks()`（`src/testing/async.ts`）；
3. **可控 promise**：`deferred()`（同文件），由用例决定何时兑现。

## 判据（A1）

测试文件里出现 `new Promise(...)`，且该表达式的括号范围内含 `setTimeout(` 或
`setInterval(` ⇒ 违规。判据只看**结构**（定时器被包进 Promise 当等待用），不看延时数值：
`0ms` 与 `700ms` 同罪 —— 前者是「等一拍」，后者是「赌时间」。

放行：

- `setImmediate` / `queueMicrotask` / `requestAnimationFrame` 不经 `new Promise` 包裹的
  写法（`setImmediate` 是 Node 的确定性下一拍，用于 `unhandledRejection` 与动态 import）；
- 带 `@wall-clock-ok` 注解的行（逃生舱，仅用于「定时器本身就是被测行为」的极少数场景，
  例如 `src/testing/timers.ts` 的自测）；
- `waitFor` / `findBy*` 不在本护栏射程：它们是 RTL 的异步收敛 API，机制不同，
  由 review 与各域测试约定约束（本护栏只堵「墙钟 sleep」这一形态）。

## 反空转

测试文件数为 0 ⇒ `scanned=0`，由框架判护栏失效（退出码 2），而不是「仓库很干净」。
"""
from __future__ import annotations

import re

from guards.core.contract import Context, Finding, Guard, GuardResult

SCOPES = (
    "src/**/__tests__/**/*.test.ts",
    "src/**/__tests__/**/*.test.tsx",
    "src/**/__tests__/**/*.spec.ts",
    "src/**/__tests__/**/*.spec.tsx",
)

# 逃生舱：仅放行「定时器本身就是被测行为」的场景（如 timers.ts 的自测）。
ESCAPE_HATCH = "@wall-clock-ok"

NEW_PROMISE_RE = re.compile(r"\bnew\s+Promise\s*\(")
# 括号范围内命中任一即违规。`setInterval` 与 `setTimeout` 同罪：都是真实时钟。
TIMER_RE = re.compile(r"\b(?:setTimeout|setInterval)\s*\(")


def _mask_comments(text: str) -> str:
    """把注释内容替换为空格（保留长度与换行 ⇒ 偏移/行号不变），并跳过字符串字面量。"""
    out = list(text)
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch in ('"', "'", "`"):
            quote = ch
            i += 1
            while i < n:
                if text[i] == "\\":
                    i += 2
                    continue
                if text[i] == quote:
                    i += 1
                    break
                i += 1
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


def _matching_paren(text: str, open_idx: int) -> int:
    """返回与 `open_idx` 处 `(` 配对的 `)` 下标；不配对返回 -1。"""
    depth = 0
    for idx in range(open_idx, len(text)):
        ch = text[idx]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return idx
    return -1


def _line_start(text: str, pos: int) -> int:
    return text.rfind("\n", 0, pos) + 1


def scan_file(ctx: Context, rel: str) -> list[Finding]:
    raw = ctx.read(rel)
    text = _mask_comments(raw)
    findings: list[Finding] = []

    for match in NEW_PROMISE_RE.finditer(text):
        open_idx = text.find("(", match.end() - 1)
        if open_idx < 0:
            continue
        close_idx = _matching_paren(text, open_idx)
        if close_idx < 0:
            continue
        body = text[open_idx + 1 : close_idx]
        if not TIMER_RE.search(body):
            continue

        line_start = _line_start(raw, match.start())
        line_end = raw.find("\n", line_start)
        if line_end < 0:
            line_end = len(raw)
        # 逃生舱：本行或紧邻的上一行带注解（多行 `new Promise(` 常见写法）。
        window_start = raw.rfind("\n", 0, max(0, line_start - 1)) + 1
        window = raw[window_start:line_end]
        if ESCAPE_HATCH in window:
            continue

        findings.append(
            Finding(
                "测试里禁止用真实时钟等待结果：new Promise 包裹了 setTimeout/setInterval。"
                "改用 vi.useFakeTimers + runAllTimersAsync / flushMicrotasks / deferred"
                f"（确实要测定时器本身时加 {ESCAPE_HATCH}）",
                rel,
                raw.count("\n", 0, match.start()) + 1,
            )
        )
    return findings


GUARD = Guard(
    id="check_test_wall_clock_waits",
    title="测试里禁止 new Promise + setTimeout 形式的墙钟等待",
    scopes=SCOPES,
    docs=".trellis/spec/unit-test/frontend-testing.md",
    fix_hint=(
        "假定时器（vi.useFakeTimers + runAllTimersAsync）/ flushMicrotasks / deferred；"
        "setImmediate 只用于 Node unhandledRejection 与动态 import 这类真实宏任务边界"
    ),
)


def check(ctx: Context) -> GuardResult:
    files = sorted({p for scope in SCOPES for p in ctx.glob(scope)})
    findings: list[Finding] = []
    for path in files:
        findings.extend(scan_file(ctx, ctx.rel(path)))

    metrics = f"{len(files)} 个测试文件 / 墙钟等待 {len(findings)} 处"
    if findings:
        return GuardResult.violated(len(files), findings, metrics=metrics)
    return GuardResult.passed(len(files), metrics=metrics)