"""事件名常量：Rust 侧带协议的通道名必须在前端 `src/shared/events.ts` 里有同值镜像（红线 5）。

## 第一性原理（为什么需要它）

红线 5 的原始问题是「同一个事件名在两个语言里各写一遍，改一边忘另一边 ⇒ 前端静默失联」。
项目已经用「常量单一源 + 前端镜像」的纪律压住它，但**纪律本身没有执行者**：

- TS 侧对本仓库的 Rust 常量零编译期知识 —— 把 `'agent-team://event'` 改成
  `'agent-team://changed'`，`tsc` 一声不响；
- 现有护栏明确把这件事排除在外：`check_terminal_foreground_arbitration.py` 的 A4 判据
  只扫 `neeko:*` 形态的**前端 DOM** 事件，并在 docstring 里写明「后端 Tauri 事件名不在射程」。

于是「双端同源」目前是一句话，不是一个判据。本护栏把它变成判据：任何带 `scheme://`
的 `pub const` 事件通道名，必须在 `src/shared/events.ts` 里逐字存在；反过来 TS 里带
`scheme://` 的常量也必须在 Rust 侧有出处（多余 = 前端在监听一个永远不会到达的事件）。

## 判据（四条）

集合在两侧都只取「名字里含 `EVENT` 标识片段 + 值是 `scheme://rest`」的常量：

- 为什么限定 `scheme://`：只有这类通道名在本仓形成了稳定的双端约定（`agent-chat://` /
  `translation://` / `browser://` / `agent-team://`）。形如 `file-changed`、`dap-event`、
  `notification-refocus` 的名字没有统一的前缀约定，而且同一命名空间里混着大量非事件常量
  （`agent/hooks/ingest/event.rs::EVENT_TURN_STARTED` 是 hook 事件键、`agent/team/manager/core.rs`
  的 `EVENT_CLAIM` 是 IPC 消息种类）—— 把它们纳进来会造出「常量 vs 通道」的假阳性。
  **边界如实声明**：A1–A3 不覆盖无协议事件名，那一半由 A4（派生形态）与各域的跨栈
  互锁测试兜住（例：`src/shared/__tests__/lspEventConstant.test.ts`）。
- 为什么要求名字含 `EVENT`：`pub const REGISTRY_BASE_URL = "https://…"` 这类业务 URL 也会
  命中 `scheme://`，而它不是事件通道。本仓的事件常量命名已经统一含 `EVENT`
  （`*_EVENT` 或 `EVENT_*`），用命名做区分而不是靠 scheme 白名单（白名单会漏掉下一个新协议）。

1. **A1 前端镜像缺失**：Rust 有、`events.ts` 没有 ⇒ 前端永远收不到（名字只在前端拼字符串时才会暴露）。
2. **A2 前端多余**：`events.ts` 有、Rust 没有 ⇒ 前端在监听一个后端从未 emit 的通道
   （红线 14 的同型：声明了却没人实现）。
3. **A3 同名常量指向不同值**：两侧同名（如 `AGENT_TEAM_EVENT`）但值不同 ⇒ 典型的手改一处。
   **覆盖率如实声明**：只判两侧都存在同名常量的那部分。本仓 `browser://` 组的命名约定
   两侧刻意不同（Rust `EVENT_BROWSER_*` vs TS `BROWSER_*_EVENT`），因此它们只受 A1/A2 的
   集合判据约束 —— 值仍然被逐字比对，只是不做「名字 → 值」的配对。
4. **A4 派生式事件名（回归入口）**：`src/**` 或 `src-tauri/src/**` 出现 `EVENT_PREFIX`
   标识符即违规。事件名是**传输层地址**，字母表由传输层决定（Tauri 2 只接受
   `[alnum - / : _]`）；项目路径 / 用户文本是**领域数据**，字母表无界。把后者拼进前者，
   名字的合法性就取决于用户给目录起什么名字 —— 2026-12-01 真机事故：`My Project` /
   `neeko.v2` 下 `listen` 直接 reject，LSP 的四条通道（会话 / 进度 / 诊断 / applyEdit）
   **整体静默失效**，且 `subscribedRef` 已赋值 ⇒ 永不重试。

   A4 是**回归闸**，不是完整判据：它拦的是「前缀常量 + 插值」这一形态（删掉前缀常量后
   该形态在命名层不可达），拦不住有人内联写 `format!("lsp-x-{path}")`。真正的保证是
   「事件名两端互锁 + 身份进载荷」—— 每个域各自的互锁测试负责那一半。
   **注释也算违规**：该标识符本身就是回归入口（「留着备用」的注释下一条提交就是复活它），
   不为注释开口子。

## 反空转

任何扫描面为空 ⇒ `GuardResult.broken`（退出码 2），而不是「仓库很干净」：

- Rust 扫到 0 个事件常量 ⇒ 正则口径失效（例如把 `&'static str` 换成 `Cow` 或 `concat!`）；
- `events.ts` 扫到 0 个带协议常量 ⇒ 镜像表被改成对象 / 拼接；
- A4 的扫描面必然非空：`src/shared/events.ts` 本身就在 `src/**` 里（它缺失时
  `_ts_events` 已经报错），所以 A4 不需要单独的反空转分支。
"""
from __future__ import annotations

import re

from guards.core.contract import Context, Finding, Guard, GuardResult

RUST_SCOPES = ("src-tauri/src/**/*.rs",)
TS_FILE = "src/shared/events.ts"
# A4 的扫描面：事件名的**消费侧**（谁在拼名字 / 谁在 listen）。
SRC_SCOPES = ("src/**/*.ts", "src/**/*.tsx", "src-tauri/src/**/*.rs")
# 派生形态的标识符片段：`LSP_DIAG_EVENT_PREFIX` 这类「名字前缀 + 插值」的载体。
DERIVATION_MARKER = "EVENT_PREFIX"

# Rust：`pub const X_EVENT: &str = "scheme://rest";`（容忍 `&'static str`）。
RUST_EVENT_CONST_RE = re.compile(
    r"""^\s*pub\s+const\s+([A-Z][A-Z0-9_]*)\s*:\s*&(?:\s*'static\s+)?str\s*=\s*"""
    r""""([a-z][a-z0-9+.\-]*://[^"]*)"\s*;""",
    re.MULTILINE,
)
# TS：`export const X_EVENT = 'scheme://rest';`
TS_CONST_RE = re.compile(
    r"""^export\s+const\s+([A-Z][A-Z0-9_]*)\s*=\s*['"]([^'"]*)['"]""", re.MULTILINE
)

GUARD = Guard(
    id="check_event_constants",
    title="事件名必须与前端逐字镜像，且不得由路径/用户文本派生（红线 5）",
    scopes=RUST_SCOPES + (TS_FILE,) + SRC_SCOPES,
    red_lines=(5,),
    docs=".trellis/spec/frontend/api-layer.md",
    fix_hint=(
        "① 双端同改事件常量（Rust 常量 + `src/shared/events.ts` 镜像）；"
        "② 身份（项目路径 / 会话 id 之外的用户文本）一律走载荷，事件名保持字面量 —— "
        "路径字母表无界，Tauri 只接受 `[alnum - / : _]`，拼进名字会让 `listen` 直接 reject"
    ),
)


def _rust_events(ctx: Context) -> dict:
    """`{字面量: (相对路径, 常量名)}` —— 只收 `pub const` 且名字含 `EVENT` 的 `scheme://` 值。"""
    found: dict = {}
    for path in ctx.glob(RUST_SCOPES[0]):
        rel = ctx.rel(path)
        for match in RUST_EVENT_CONST_RE.finditer(ctx.read_tolerant(rel)):
            name, literal = match.group(1), match.group(2)
            if "EVENT" not in name:
                continue
            # 同名重复声明（不同模块各一份）不在这里判：那是 Rust 编译期的事。
            found.setdefault(literal, (rel, name))
    return found


def _ts_events(ctx: Context) -> dict:
    """`{字面量: 常量名}` —— 只收具名导出的 `scheme://` 常量。"""
    found: dict = {}
    for name, literal in TS_CONST_RE.findall(ctx.read(TS_FILE)):
        if "://" not in literal:
            continue
        found.setdefault(literal, name)
    return found


def _derivation_hits(ctx: Context) -> list:
    """`[(相对路径, 行号, 行文本)]` —— `src/**` / `src-tauri/src/**` 里出现派生标识符的行。

    扫**全文**（含注释与测试）：该标识符本身就是回归入口，不为注释开口子。
    """
    hits: list = []
    for pattern in SRC_SCOPES:
        for path in ctx.glob(pattern):
            rel = ctx.rel(path)
            for lineno, line in enumerate(ctx.read_tolerant(rel).splitlines(), 1):
                if DERIVATION_MARKER in line:
                    hits.append((rel, lineno, line.strip()))
    return hits


def check(ctx: Context) -> GuardResult:
    rust = _rust_events(ctx)
    ts = _ts_events(ctx)

    # 反空转：两侧任一为空都说明口径失效（正则/文件搬家），不是「仓库干净」。
    if not rust:
        return GuardResult.broken(
            f"在 {RUST_SCOPES[0]} 下扫到 0 个带协议的事件常量 —— 判据口径失效"
            "（常量形态变了？如 `&'static str` / `concat!` / 非 `pub`）",
            scanned=0,
        )
    if not ts:
        return GuardResult.broken(
            f"{TS_FILE} 里扫到 0 个带协议的常量 —— 判据口径失效（镜像表被改成对象/拼接？）",
            scanned=0,
        )

    findings: list[Finding] = []

    # A1：Rust 有、前端没有。
    for literal in sorted(set(rust) - set(ts)):
        rel, name = rust[literal]
        findings.append(
            Finding(
                f"A1 前端镜像缺失：{name} 声明了事件通道 {literal!r}，"
                f"但 {TS_FILE} 里没有同值常量 —— 前端永远收不到（红线 5）",
                rel,
            )
        )

    # A2：前端有、Rust 没有（监听一个不存在的通道）。
    for literal in sorted(set(ts) - set(rust)):
        findings.append(
            Finding(
                f"A2 前端多余：{TS_FILE} 的 {ts[literal]} = {literal!r} 在 Rust 侧没有任何"
                " `pub const ..._EVENT` 出处 —— 监听一个后端从未 emit 的通道（红线 14 同型）",
                TS_FILE,
            )
        )

    # A3：同名常量指向不同值（手改一处的典型形态；覆盖率见模块文档）。
    rust_by_name = {name: literal for literal, (_, name) in rust.items()}
    ts_by_name = {name: literal for literal, name in ts.items()}
    for name in sorted(set(rust_by_name) & set(ts_by_name)):
        if rust_by_name[name] != ts_by_name[name]:
            findings.append(
                Finding(
                    f"A3 同名常量值不一致：{name} 在 Rust 是 {rust_by_name[name]!r}，"
                    f"在 {TS_FILE} 是 {ts_by_name[name]!r}",
                    rust[rust_by_name[name]][0],
                )
            )

    metrics = f"Rust {len(rust)} 个通道名 / TS {len(ts)} 个（镜像 {len(set(rust) & set(ts))} 个）"
    notes = tuple(
        f"  {literal}  ←  {rust[literal][0]}::{rust[literal][1]}"
        for literal in sorted(rust)
    )

    # A4：派生式事件名（回归闸）。
    # 不需要反空转分支：`TS_FILE`（`src/shared/events.ts`）本身就在 `src/**` 里，
    # 它缺失时 `_ts_events` 已经报错；扫描面不会「静默为空」。
    for rel, lineno, line in _derivation_hits(ctx):
        findings.append(
            Finding(
                f"A4 派生式事件名：{rel}:{lineno} 出现 `{DERIVATION_MARKER}`"
                f"（{line[:80]}）—— 事件名是传输层地址（Tauri 只接受 [alnum - / : _]），"
                "项目路径 / 用户文本是领域数据（字母表无界）。把后者拼进名字会让"
                "`listen` 直接 reject（2026-12-01：含空格 / 点的项目 LSP 四条通道静默失效）。"
                "身份一律走载荷（如 `projectPath`），名字保持字面量常量",
                rel,
            )
        )

    if findings:
        return GuardResult.violated(len(rust) + len(ts), findings, metrics=metrics, notes=notes)
    return GuardResult.passed(len(rust) + len(ts), metrics=metrics, notes=notes)
