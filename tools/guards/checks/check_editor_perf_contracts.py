"""编辑器性能契约护栏（2026-12-16 性能治理沉淀）。

背景：T1–T3 + RC5 期间反复出现同一类事故——新代码把「同步重活 / 裸防抖 / 热路径
强制布局读 / WKWebView 昂贵 CSS」接回编辑器事务总线，单测测不出（jsdom 无布局），
只能在真机 WKWebView 上爆成 70%+ CPU。本护栏把四条契约做成 `check:quick` 确定性门禁：

| # | 判据 | 为什么 |
| --- | --- | --- |
| 1 | editor/lsp 生产源码禁止裸 `setTimeout`/`setInterval`（白名单外） | 编辑后派生必须走 `postEditScheduler`/`trailingDebounce`（单定时器/优先级/可见性门）；自持 timer 正是 4 条派生链互相放大的来源 |
| 2 | `updateListener.of(...)` 回调体内禁止布局属性读 | `coordsAtPos`/`getClientRects`/`scrollTop` 等会强制同步布局，按事务数放大（T3）；发布必须经 rAF 合帧 + 缓存 |
| 3 | `editor.css` 必须保留 `.cm-editor .cm-gutter { min-height: 0 !important }` | WKWebView 下 CM 的 `.cm-gutter { min-height:100% }` 让每次打字布局 13ms；归零降到 2ms（RC5，CPU 70%→20%） |
| 4 | `src/dev/editorPerfBench` 禁止被生产代码静态 import（仅 debugBridge 的 DEV 动态加载） | 自动基准是诊断工具，不能进生产包 |

判据全部可单测（见 `tools/guards/tests/test_check_editor_perf_contracts.py`）。
"""
from __future__ import annotations

import re

from guards.core.contract import Context, Finding, Guard, GuardResult

TIMER_SCOPES = (
    "src/features/editor/**/*.ts",
    "src/features/editor/**/*.tsx",
    "src/features/lsp/**/*.ts",
    "src/features/lsp/**/*.tsx",
)
ALL_TS_SCOPES = ("src/**/*.ts", "src/**/*.tsx")
CSS_SCOPE = "src/styles/components/editor.css"

GUARD = Guard(
    id="check_editor_perf_contracts",
    title="编辑器性能契约：禁裸防抖 / updateListener 禁布局读 / gutter min-height 契约 / 基准隔离",
    scopes=TIMER_SCOPES + ALL_TS_SCOPES + (CSS_SCOPE,),
    docs=".trellis/spec/frontend/editor-performance.md",
    fix_hint=(
        "编辑后派生改用 postEditScheduler / trailingDebounce（禁裸 setTimeout）；"
        "updateListener 内只置标记，布局读放 rAF 之后或缓存；"
        "editor.css 保留 .cm-editor .cm-gutter { min-height: 0 !important }；"
        "dev 基准只经 debugBridge 的 import.meta.env.DEV 动态 import"
    ),
)

# ── 判据 1 白名单（每个文件一处理由；新增必须说明为何不是编辑派生链）──────────
TIMER_ALLOWLIST: dict[str, str] = {
    "src/features/editor/utils/postEditScheduler.ts": "调度原语自身（唯一允许的编辑派生定时器）",
    "src/features/editor/utils/trailingDebounce.ts": "通用尾随防抖原语（git 事件派生）",
    "src/features/editor/utils/framePublisher.ts": "rAF 合帧原语（jsdom 降级路径用 setTimeout）",
    "src/features/editor/api/editorComposition.ts": "IME 组字状态机（settle 探测）",
    "src/features/editor/hooks/useEditorDocSync.ts": "文档回写 idle 定时（300ms 快照同步）",
    "src/features/editor/components/EditorGroupLayout.tsx": "布局拖拽 UI 防抖（非编辑派生）",
    "src/features/editor/components/SelectionToolbar.tsx": "选区胶囊展示延迟（纯 UI 定时，选区停稳才渲染；非编辑派生链）",
    "src/features/editor/navigateCaret.ts": "导航高亮闪烁清理计时器（UI）",
    "src/features/editor/searchPanel.ts": "查找替换二次确认 3s UI 计时器",
    "src/features/editor/translation/tauriTurn.ts": "翻译请求 abort 超时（非编辑派生）",
    "src/features/lsp/hooks/lspCompletionDebounce.ts": "补全源请求级 latest-wins 去抖（非编辑派生）",
    "src/features/lsp/idleRefCountedCache.ts": "LSP 客户端闲置回收计时器",
    "src/features/lsp/requestTracker.ts": "LSP 请求超时追踪计时器",
}

RE_RAW_TIMER = re.compile(r"\b(?:window\.)?set(?:Timeout|Interval)\s*\(")
RE_LAYOUT_READ = re.compile(
    r"\.(?:coordsAtPos|coordsAtChar|getBoundingClientRect|getClientRects"
    r"|clientHeight|clientWidth|scrollHeight|scrollWidth|scrollTop|scrollLeft)\b"
)
RE_GUTTER_RULE = re.compile(
    r"(?m)^[ \t]*\.cm-editor\s+\.cm-gutter\s*\{([^}]*)\}"
)
RE_MIN_HEIGHT_ZERO = re.compile(r"min-height\s*:\s*0\s*!important")
RE_PERF_BENCH_REF = re.compile(
    r"(?:from\s+|import\s*\(\s*|require\s*\(\s*)['\"][^'\"]*(?:editorPerfBench|devPerfBench)[^'\"]*['\"]"
)
RE_STATIC_PERF_BENCH_IMPORT = re.compile(
    r"(?m)^\s*(?:import|export)\s+[^;\n]*from\s+['\"][^'\"]*(?:editorPerfBench|devPerfBench)"
)
RE_DEV_GUARD = re.compile(r"if\s*\(\s*import\.meta\.env\.DEV\s*\)")


def _is_test(rel: str) -> bool:
    return (
        "__tests__" in rel
        or rel.startswith("src/testing/")
        or rel.endswith(".test.ts")
        or rel.endswith(".test.tsx")
    )


def strip_ts_noise(src: str, *, strip_strings: bool = True) -> str:
    """剥掉 TS 注释（始终）与字符串字面量（可选），保留换行以维持行号。"""
    out: list[str] = []
    i = 0
    n = len(src)
    while i < n:
        c = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            while i < n and src[i] != "\n":
                out.append(" ")
                i += 1
        elif c == "/" and nxt == "*":
            out.append("  ")
            i += 2
            while i < n and not (src[i] == "*" and i + 1 < n and src[i + 1] == "/"):
                out.append("\n" if src[i] == "\n" else " ")
                i += 1
            if i < n:
                out.append("  ")
                i += 2
        elif c in ('"', "'", "`"):
            quote = c
            if not strip_strings:
                out.append(c)
                i += 1
                while i < n and src[i] != quote:
                    if src[i] == "\\" and i + 1 < n:
                        out.append(src[i])
                        out.append(src[i + 1])
                        i += 2
                        continue
                    out.append(src[i])
                    i += 1
                if i < n:
                    out.append(quote)
                    i += 1
                continue
            out.append(" ")
            i += 1
            while i < n and src[i] != quote:
                if src[i] == "\\" and i + 1 < n:
                    out.append("  ")
                    i += 2
                    continue
                out.append("\n" if src[i] == "\n" else " ")
                i += 1
            if i < n:
                out.append(" ")
                i += 1
        else:
            out.append(c)
            i += 1
    return "".join(out)


def extract_call_args(code: str, needle: str) -> list[tuple[int, str]]:
    """在已剥噪声的代码中提取 `needle(...)` 的括号内文本（括号计数匹配）。返回 [(起点, 参数文本)]。"""
    results: list[tuple[int, str]] = []
    idx = 0
    while True:
        pos = code.find(needle, idx)
        if pos < 0:
            break
        start = pos + len(needle)
        depth = 1
        i = start
        while i < len(code) and depth > 0:
            ch = code[i]
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
            i += 1
        if depth == 0:
            results.append((start, code[start : i - 1]))
        idx = pos + len(needle)
    return results


def timer_findings(rel: str, raw: str) -> list[Finding]:
    """判据 1：裸 setTimeout/setInterval（白名单外）。"""
    if _is_test(rel) or rel in TIMER_ALLOWLIST:
        return []
    code = strip_ts_noise(raw)
    out: list[Finding] = []
    for idx, line in enumerate(code.splitlines(), start=1):
        m = RE_RAW_TIMER.search(line)
        if m:
            out.append(
                Finding(
                    f"裸 `{m.group(0)[:-1].strip()}` 防抖/轮询 —— 编辑派生请走 "
                    "postEditScheduler / trailingDebounce（或加进 TIMER_ALLOWLIST 并写原因）",
                    rel,
                    idx,
                )
            )
    return out


def update_listener_findings(rel: str, raw: str) -> list[Finding]:
    """判据 2：updateListener 回调体内禁止布局属性读。"""
    if _is_test(rel):
        return []
    code = strip_ts_noise(raw)
    out: list[Finding] = []
    for start, args in extract_call_args(code, "updateListener.of("):
        for m in RE_LAYOUT_READ.finditer(args):
            line = code[: start + m.start()].count("\n") + 1
            out.append(
                Finding(
                    f"updateListener 回调内读布局属性 `{m.group(0).lstrip('.')}` —— "
                    "强制同步布局按事务数放大；请改成置标记 + rAF 合帧（或读缓存）",
                    rel,
                    line,
                )
            )
    return out


def gutter_css_findings(css: str, rel: str = CSS_SCOPE) -> list[Finding]:
    """判据 3：editor.css 必须保留 `.cm-editor .cm-gutter { min-height: 0 !important }`。"""
    code = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), css, flags=re.S)
    for m in RE_GUTTER_RULE.finditer(code):
        if RE_MIN_HEIGHT_ZERO.search(m.group(1)):
            return []
    line = code[: code.find(".cm-gutter")].count("\n") + 1 if ".cm-gutter" in code else 1
    return [
        Finding(
            "缺少 `.cm-editor .cm-gutter { min-height: 0 !important }` —— "
            "WKWebView 下 CM base theme 的 min-height:100% 会让每次打字布局 ~13ms（性能回归）",
            rel,
            line,
        )
    ]


def perf_bench_isolation_findings(rel: str, raw: str) -> list[Finding]:
    """判据 4：自动基准只能由 debugBridge 在 DEV 动态加载。"""
    if _is_test(rel) or rel.startswith("src/dev/") or rel == "src/app/debugBridge.ts":
        return []
    code = strip_ts_noise(raw, strip_strings=False)
    out: list[Finding] = []
    m = RE_PERF_BENCH_REF.search(code)
    if m:
        line = code[: m.start()].count("\n") + 1
        out.append(
            Finding(
                "生产代码引用 dev 性能基准（editorPerfBench）—— "
                "只能由 src/app/debugBridge.ts 在 import.meta.env.DEV 下动态 import",
                rel,
                line,
            )
        )
    return out


def debug_bridge_findings(raw: str) -> list[Finding]:
    if "editorPerfBench" not in raw:
        return []
    out: list[Finding] = []
    line = raw[: raw.find("editorPerfBench")].count("\n") + 1
    if RE_STATIC_PERF_BENCH_IMPORT.search(strip_ts_noise(raw, strip_strings=False)):
        out.append(
            Finding(
                "debugBridge 不得静态 import editorPerfBench（会打进生产包）—— 用 DEV 条件下动态 import",
                "src/app/debugBridge.ts",
                line,
            )
        )
    if not RE_DEV_GUARD.search(strip_ts_noise(raw)):
        out.append(
            Finding(
                "debugBridge 装载 editorPerfBench 必须包在 `if (import.meta.env.DEV)` 内",
                "src/app/debugBridge.ts",
                line,
            )
        )
    return out


def check(ctx: Context) -> GuardResult:
    findings: list[Finding] = []
    seen: set[str] = set()

    for pattern in TIMER_SCOPES:
        for path in ctx.glob(pattern):
            rel = ctx.rel(path)
            if _is_test(rel):
                continue
            seen.add(rel)
            findings.extend(timer_findings(rel, ctx.read_tolerant(rel)))

    for pattern in ALL_TS_SCOPES:
        for path in ctx.glob(pattern):
            rel = ctx.rel(path)
            if _is_test(rel):
                continue
            seen.add(rel)
            raw = ctx.read_tolerant(rel)
            findings.extend(update_listener_findings(rel, raw))
            findings.extend(perf_bench_isolation_findings(rel, raw))
            if rel == "src/app/debugBridge.ts":
                findings.extend(debug_bridge_findings(raw))

    for path in ctx.glob(CSS_SCOPE):
        rel = ctx.rel(path)
        seen.add(rel)
        findings.extend(gutter_css_findings(ctx.read_tolerant(rel), rel))

    scanned = len(seen)
    findings = sorted(findings, key=lambda f: (f.file, f.line, f.message))
    metrics = (
        f"{scanned} 个文件 / 定时器白名单 {len(TIMER_ALLOWLIST)} 个 / {len(findings)} 处违规"
    )
    if findings:
        return GuardResult.violated(scanned, findings, metrics=metrics)
    return GuardResult.passed(scanned, metrics=metrics)
