"""生产源文件规模红线（≤500 行）的 **ratchet** 门禁。

背景：`check_component_size` 只覆盖前端 `components/` 与 `hooks/`（300 行）。
`src/shared/store` / `src/shared/utils` / `src/shared/types` / `src/features/*/store` /
`src/features/*/api` 以及**整个 Rust 后端**没有任何规模约束。护栏首版落地时实测：
净生产码 >500 行的文件 64 个、合计 55,915 行 —— 没有任何门禁拦得住新增的同级文件。

**当前存量以本护栏的 metrics 行为准**（`基线 N 个` 即存量欠债数），不在此处维护副本：
行数会随还债变化，写在注释里的数字必然滞后。

与 `check_component_size` 的边界：后者的 scope（`src/**/components/**`、`src/**/hooks/**`）
已从本护栏排除，避免两本基线重复记账 —— 那两处由 300 行红线管辖，比 500 更严。

判据与 `check_component_size` 同构（ratchet）：

- 未登记在基线的文件：`> max_lines` 即违规（新债止步）；
- 已登记在基线的文件：只允许**缩小**（`> 基线值` 即违规）；
- 基线台账缺失 / 不可解析 → 护栏失效（退出码 2），不是代码违规。

行数口径是**净生产码**：Rust 文件减去 `#[cfg(test)]` 块（内联测试不是生产码），TS/TSX 按整文件计
（测试文件在 scope 外）。这样「把内联测试搬到 `tests.rs`」不会被算作瘦身，而**真正搬出**内联测试
会如实反映在净生产码上。

数据定义文件（`types.rs` / `types.ts`）同样计入 —— 行数对它们也有信息量：
`lsp/plugin/types.rs` 1019 行是 33 个插件的能力表，字段塌缩往往比拆文件更能降低它。
若某文件确属纯声明表，正确的拆分姿势是**按域分组**到 `types/` 子模块，而不是按行数硬切。

基线由脚本一次性生成（**禁手抄**），生成器与判据共用同一份 `_is_excluded` / `_net_lines`：

```bash
python3 - <<'EOF'
import json, pathlib, sys
sys.path.insert(0, "tools")
from guards.checks.check_file_size import SCOPES, _is_excluded, _net_lines
root = pathlib.Path(".")
files = {p for pat in SCOPES for p in root.glob(pat) if p.is_file()}
bad = {}
for p in files:
    rel = p.as_posix()
    if _is_excluded(rel):
        continue
    n = _net_lines(p)
    if n is not None and n > 500:
        bad[rel] = n
json.dump({"max_lines": 500,
           "note": "基线一次性生成（禁手抄）；只许缩小。",
           "baseline": dict(sorted(bad.items()))},
          open("tools/guards/ledger/file_size.json", "w"), ensure_ascii=False, indent=2)
print(f"{len(bad)} files")
EOF
```

存量还债（把基线条目逐个拆到 ≤500）是独立任务，不由本护栏完成。
"""
from __future__ import annotations

import re

from guards.core.contract import Context, Finding, Guard, GuardResult
from guards.core.ledger import LedgerError, load_ledger

SCOPES = (
    "src-tauri/src/**/*.rs",
    "src/**/*.ts",
    "src/**/*.tsx",
)

_CFG_TEST = re.compile(r"^#\[cfg\(.+\)\]$")

GUARD = Guard(
    id="check_file_size",
    title="生产源文件规模 ≤500 行（ratchet：新债止步、旧债只许缩小）",
    scopes=SCOPES,
    red_lines=(),
    docs=".trellis/spec/backend/quality-guidelines.md",
    ledger="file_size",
    fix_hint=(
        "超线时按**职责**抽取到同级独立文件（抽取只迁移逻辑与依赖，行为零漂移）；"
        "已登记基线的文件只允许缩小，不得回涨。数据定义文件按域分组拆，禁止按行数硬切。"
    ),
)


def _is_excluded(rel: str) -> bool:
    """测试文件与已由 `check_component_size`（300 行）管辖的组件/hook。"""
    return (
        "__tests__" in rel
        or rel.endswith((".test.ts", ".test.tsx", ".test-d.ts"))
        or rel.startswith(("src/testing/", "src/dev/"))
        or rel.endswith("_tests.rs")
        or rel.endswith("/tests.rs")
        or "/tests/" in rel
        or re.search(r"src/.*/(components|hooks)/", rel) is not None
    )


def _is_cfg_test(line: str) -> bool:
    """`#[cfg(test)]` / `#[cfg(all(test, ...))]`；`#[cfg(not(test))]` 不算测试块。"""
    stripped = line.strip()
    if not _CFG_TEST.match(stripped):
        return False
    body = stripped[len("#[cfg(") : -2]
    if body.startswith("not("):
        return False
    return body == "test" or "test" in body


def _inline_test_lines(lines: list[str]) -> int:
    """内联 `#[cfg(test)]` 条目占的行数（按花括号配平；无花括号的声明式条目按 1 行）。"""
    total = 0
    i = 0
    while i < len(lines):
        if _is_cfg_test(lines[i]):
            depth = 0
            opened = False
            j = i
            while j < len(lines):
                depth += lines[j].count("{") - lines[j].count("}")
                if "{" in lines[j]:
                    opened = True
                if opened and depth <= 0:
                    break
                j += 1
            if not opened:
                total += 1
                i += 1
                continue
            total += j - i + 1
            i = j + 1
        else:
            i += 1
    return total


def _net_lines(path) -> int | None:
    """净生产码行数；读取失败（非 UTF-8 / IO）返回 None 由调用方跳过。"""
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    lines = text.splitlines()
    if path.suffix != ".rs":
        return len(lines)
    return len(lines) - _inline_test_lines(lines)


def evaluate(records: list[tuple[str, int]], baseline: dict, max_lines: int) -> list[Finding]:
    """纯判据（便于单测直接喂记录）。`records` = [(rel, lines)]。"""
    findings: list[Finding] = []
    for rel, lines in records:
        limit = baseline.get(rel, max_lines)
        if lines <= limit:
            continue
        if rel in baseline:
            findings.append(
                Finding(
                    f"{rel}: {lines} 行 > 基线 {limit} 行 —— ratchet 只许缩小（不得回涨）；"
                    "拆分后请下调基线值",
                    rel,
                    0,
                )
            )
        else:
            findings.append(
                Finding(
                    f"{rel}: {lines} 行 > {max_lines} 行红线 —— 新增/未登记文件不得越线；"
                    "按职责抽取到同级独立文件",
                    rel,
                    0,
                )
            )
    return findings


def check(ctx: Context) -> GuardResult:
    try:
        ledger = load_ledger(
            "file_size",
            required_keys=("max_lines", "baseline"),
            allow_empty_keys=("baseline",),
        )
    except LedgerError as exc:
        return GuardResult.broken(str(exc))

    max_lines = int(ledger["max_lines"])
    baseline = dict(ledger["baseline"])

    records: list[tuple[str, int]] = []
    for pattern in SCOPES:
        for path in ctx.glob(pattern):
            rel = ctx.rel(path)
            if _is_excluded(rel):
                continue
            lines = _net_lines(path)
            if lines is None:
                continue
            records.append((rel, lines))

    findings = evaluate(records, baseline, max_lines)
    present = {rel for rel, _ in records}
    stale = sorted(set(baseline) - present)
    metrics = (
        f"{len(records)} 个生产文件 / 基线 {len(baseline)} 个（残留 {len(stale)}）"
        f" / {len(findings)} 处越线"
    )
    notes = tuple(f"基线残留（文件已删，可清理）：{s}" for s in stale)
    if findings:
        return GuardResult.violated(len(records), findings, metrics=metrics, notes=notes)
    return GuardResult.passed(len(records), metrics=metrics, notes=notes)
