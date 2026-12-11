"""刷新图标按钮必须复用 RefreshIconButton。

只检查带刷新/重载可访问命名的按钮：RefreshCw 也用于 sync、restart 和文字按钮，
这些语义不属于共享刷新按钮的范围。
"""
from __future__ import annotations

import re

from guards.core.contract import Context, Finding, Guard, GuardResult

# 只匹配一个按钮元素的浅层 JSX；刷新按钮当前没有嵌套同名 button/Button。
BUTTON_BLOCK = re.compile(
    r"(?P<open><(?P<tag>button|Button)\b[^>]*>)(?P<body>.*?)(?P<close></(?P=tag)>)",
    re.DOTALL,
)
REFRESH_ICON = re.compile(r"<(?:RefreshCw|RotateCw)\b")
REFRESH_LABEL = re.compile(
    r"(?:aria-label|title)\s*=\s*['\"][^'\"]*(?:refresh|reload)[^'\"]*['\"]",
    re.IGNORECASE,
)

GUARD = Guard(
    id="check_refresh_button_reuse",
    title="图标式刷新按钮必须复用 RefreshIconButton",
    scopes=("src/**/*.tsx",),
    docs=".trellis/spec/frontend/component-guidelines.md",
    fix_hint=(
        "读数据的图标式刷新入口改用 `@/shared/components/RefreshIconButton`，"
        "并把 owner 的 loading / refreshing 传给必填的 `refreshing` prop；"
        "sync / restart / 文字按钮不属于本护栏。"
    ),
)


def check(ctx: Context) -> GuardResult:
    files = [
        path
        for path in ctx.glob("src/**/*.tsx")
        if not path.name.endswith(".test.tsx")
        and ctx.rel(path) != "src/shared/components/RefreshIconButton.tsx"
    ]
    if not files:
        return GuardResult.broken(
            "刷新按钮扫描集为空：src/**/*.tsx 没有可检查的生产组件",
        )

    findings: list[Finding] = []
    for path in files:
        rel = ctx.rel(path)
        source = ctx.read_tolerant(rel)
        for match in BUTTON_BLOCK.finditer(source):
            block = match.group(0)
            if not REFRESH_ICON.search(block) or not REFRESH_LABEL.search(block):
                continue
            line = source.count("\n", 0, match.start()) + 1
            findings.append(
                Finding(
                    "图标式刷新按钮直接渲染 RefreshCw/RotateCw；改用共享 RefreshIconButton",
                    rel,
                    line,
                )
            )

    metrics = f"{len(files)} 个生产 TSX / 命中 {len(findings)} 处"
    if findings:
        return GuardResult.violated(len(files), findings, metrics=metrics)
    return GuardResult.passed(len(files), metrics=metrics)
