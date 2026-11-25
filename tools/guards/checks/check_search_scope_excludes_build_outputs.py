"""文档里的全仓搜索示例必须排除构建产物与依赖目录。

## 第一性原理

规则正文（`docs/best-practices/general.md` §6）说的是：**一条命令的耗时不该由「仓库里有哪些
构建产物」决定**。本仓 `src-tauri/target/` 有 32.8 万文件 / 198 GB、`node_modules/` 有 4.5 万
文件 —— 一次 `grep -rn <pat> src/ src-tauri/` 实测跑 **26 分钟**且全程无输出（看起来像卡死）。

这条规则有两种失效方式，本护栏只钉能确定的那一种：

1. **执行者不守规则**（AI/人当次搜索忘了限界）→ 无法静态判定，归 `prose` + AI 复审。
2. **文档把错误写法当范本教出去** → 可判定，且危害更大：`AGENTS.md` / `.trellis/spec/**` /
   `docs/**` 里的示例会被逐个会话照抄。实测本仓三处「修改前先搜索」的范本全是
   `grep -r "<x>" .` —— 规则与示例自相矛盾，比没有规则更糟。

## 判据

扫描文档（`*.md`）里**围栏代码块内**的 `grep` / `find` 命令行，命中即违规：

A. `grep` 带递归标志（`-r` / `-R` / `--recursive`）且**路径参数**是仓库根（`.` / `./` /
   `src/ src-tauri/` 这类包含构建产物的组合），且整条命令既没有 `--include` / `--exclude-dir`
   也没有 `--exclude`。

B. `find` 的起始路径是仓库根（`.` / `./`）且没有 `-path` / `-prune` / `-maxdepth` 之一 ——
   `find . -type f | wc -l` 这类「先量再搜」的写法必须限界，否则量一次就是几分钟。

只判**代码块内**的命令行：散文里提到 `grep -r <pat> .` 是在讲反例（本文档自己就大量出现），
把它判违规会逼着作者删掉「这是错的」这句话。

## 例外

- `rg` **完全不判**：ripgrep 默认尊重 `.gitignore`，`node_modules/` 与 `target/` 已在其中。
  刻意的 `rg --no-ignore` 同理不判 —— 那是作者已作出取舍的地方，静态扫描不该替代他的判断。
- 指向**源码子集**的递归搜索不判（`grep -rn "x" src/ --include=*.ts`、`grep -rn "x" src-tauri/src/`）
  —— 作用域本身已排除构建产物。

## 已知盲区（刻意不扩）

- **只认围栏代码块**（``` / ~~~）。markdown 的 4 空格缩进代码块不扫 —— 本仓实时面里没有这种
  写法，加进去就得同时处理嵌套列表缩进，误报率高于收益。若将来出现，按围栏写法改写。
- **单行命令的 `;` / `&&` 串联不拆**：`grep -r x . && echo ok` 整行按一条判，结论仍然正确
  （含仓库根 ⇒ 违规），只是报错行号指向整行。
"""
from __future__ import annotations

import re

from guards.core.contract import Context, Finding, Guard, GuardResult

# 实时面：规则正文 + 会被逐个会话照抄的范本层（历史归档刻意不扫 —— 改它等于篡改历史，
# 与 check_script_references 的 SCAN_PATTERNS 同一取舍）。
SCAN_PATTERNS = (
    "AGENTS.md",
    "src/AGENTS.md",
    "src-tauri/AGENTS.md",
    "CONTRIBUTING.md",
    "CONTRIBUTING_CN.md",
    "docs/**/*.md",
    ".trellis/spec/**/*.md",
    ".agents/skills/**/*.md",
)

# 围栏代码块：``` / ~~~ 起止（允许语言标记）。
RE_FENCE = re.compile(r"^\s*(```+|~~~+)")

# 递归搜索的路径参数里出现这些即视为「包含构建产物」的作用域。
# 注意 `src/` **不在**此列：它不含构建产物，`grep -rn "x" src/` 是合法写法。
# `src-tauri/` 必须列：它的 `target/` 是本仓最大的文件集群。
BUILD_OUTPUT_SCOPES = frozenset({".", "./", "src-tauri/", "src-tauri"})

# 一条命令里出现这些标志 = 已显式限界。
LIMIT_FLAGS = ("--include", "--exclude-dir", "--exclude=", "-path", "-prune", "-maxdepth")

# 允许例外：同一行或**紧邻上一行**写明这是反例（"错误" / "禁止" / "不要" / "❌"）。
# 限制在上一行（而非整块）：一个标记免除整个代码块，等于把判据变成一句注释就能绕过。
EXEMPT_MARKERS = ("错误", "禁止", "不要用", "❌", "反例")

RE_GREP = re.compile(r"\bgrep\b")
RE_FIND = re.compile(r"\bfind\b")
RE_RECURSIVE = re.compile(r"(?:^|\s)-[A-Za-z]*[rR][A-Za-z]*(?:\s|$)|--recursive")
RE_FLAG = re.compile(r"(?:^|\s)--?[\w-]+")

GUARD = Guard(
    id="check_search_scope_excludes_build_outputs",
    title="文档代码块里的全仓搜索示例必须排除构建产物与依赖目录",
    scopes=("AGENTS.md", "src/AGENTS.md", "src-tauri/AGENTS.md", "docs/", ".trellis/spec/", ".agents/skills/"),
    docs="docs/best-practices/general.md",
    fix_hint=(
        "代码块里的搜索改成 `rg <pat> <源码子树>`；必须用 grep 时加 `--include=*.ts` 并把路径"
        "限定到源码子树（`src/`、`src-tauri/src/`），禁止 `.` 与 `src/ src-tauri/`。"
        "规则全文：docs/best-practices/general.md §6"
    ),
)


def _code_block_lines(text: str) -> list:
    """返回 [(行号, 行内容)]，只含围栏代码块内的行。"""
    out: list = []
    inside = False
    for lineno, line in enumerate(text.splitlines(), start=1):
        if RE_FENCE.match(line):
            inside = not inside
            continue
        if inside:
            out.append((lineno, line))
    return out


def _is_exempt(lines: list, index: int) -> bool:
    """本行或紧邻上一行带反例标记。"""
    for offset in (0, -1):
        pos = index + offset
        if pos < 0:
            continue
        if any(marker in lines[pos] for marker in EXEMPT_MARKERS):
            return True
    return False


def _scope_args(command: str) -> list:
    """命令行里的非标志参数（含路径）。粗略切分即可 —— 只用来判「有没有给仓库根」。"""
    args = []
    for token in command.split():
        if token.startswith("-"):
            continue
        args.append(token)
    return args


def _grep_violation(command: str) -> bool:
    if not RE_RECURSIVE.search(command):
        return False
    if any(flag in command for flag in LIMIT_FLAGS):
        return False
    args = _scope_args(command)
    # args[0] = `grep` 本身；其余里出现构建产物作用域即违规
    return any(arg in BUILD_OUTPUT_SCOPES for arg in args[1:])


def _find_violation(command: str) -> bool:
    if any(flag in command for flag in ("-path", "-prune", "-maxdepth")):
        return False
    args = _scope_args(command)
    if not args or args[0] != "find":
        return False
    return len(args) > 1 and args[1] in (".", "./")


def check(ctx: Context) -> GuardResult:
    files = sorted({path for pattern in SCAN_PATTERNS for path in ctx.glob(pattern)})
    if not files:
        return GuardResult.broken(
            "实时面一个文档都没扫到 —— SCAN_PATTERNS 或仓库布局已变，本护栏实际什么都没查"
        )

    findings: list[Finding] = []
    code_lines = 0
    for path in files:
        rel = ctx.rel(path)
        block = [
            (lineno, line)
            for lineno, line in _code_block_lines(path.read_text(encoding="utf-8", errors="ignore"))
        ]
        texts = [line for _, line in block]
        for index, (lineno, line) in enumerate(block):
            if _is_exempt(texts, index):
                continue
            code_lines += 1
            if RE_GREP.search(line) and _grep_violation(line):
                findings.append(
                    Finding(
                        "文档代码块里的 grep 递归搜索作用域包含仓库根，会扫进 "
                        "src-tauri/target/（32.8 万文件）与 node_modules/；"
                        "改用 `rg`，或加 --include 并限定到源码子树",
                        rel,
                        lineno,
                    )
                )
            elif RE_FIND.search(line) and _find_violation(line):
                findings.append(
                    Finding(
                        "文档代码块里的 find 以仓库根为起点且未限界（-path / -prune / -maxdepth）；"
                        "限定到源码子树",
                        rel,
                        lineno,
                    )
                )

    metrics = f"{len(files)} 个文档 / {code_lines} 行代码块 / 命中 {len(findings)} 处"
    if findings:
        return GuardResult.violated(len(files), findings, metrics=metrics)
    return GuardResult.passed(len(files), metrics=metrics)
