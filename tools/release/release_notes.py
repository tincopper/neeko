#!/usr/bin/env python3
"""生成 Release 正文：分类更新内容（新功能 / 改进 / 修复）+ Installation 说明。

跨语言契约：本脚本输出的章节标题（`## 新功能` / `## 改进` / `## 修复`）由应用内
`src-tauri/src/updater/changelog.rs::parse_release_notes` 解析。改标题文案必须同时改两侧。

用法：
    python3 tools/release/release_notes.py                 # 按仓库内最新状态生成
    python3 tools/release/release_notes.py --prev-tag v1.0.15
    python3 tools/release/release_notes.py --range v1.0.16..HEAD

实现契约见 `.trellis/tasks/...` → `.trellis/spec/backend/updater-domain.md`：
- 范围 = `<上一 tag>..HEAD`；上一 tag = 小于当前版本的最新 `v*` tag（无 tag → 全部历史）；
- 排除 merge commit（`git log --no-merges`）与非 conventional 提交；
- 分类：feat → 新功能；fix → 修复；perf / refactor → 改进；其余类型（chore/docs/test/ci/build/style…）
  不入正文；
- 条目文本 = `scope: description`（无 scope 时仅 description）。
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

CATEGORY_FEATURE = "新功能"
CATEGORY_IMPROVEMENT = "改进"
CATEGORY_FIX = "修复"

#: 输出章节顺序（与 Rust 侧 `ChangelogCategory` 的分组展示顺序一致）
CATEGORY_ORDER: Tuple[str, ...] = (CATEGORY_FEATURE, CATEGORY_IMPROVEMENT, CATEGORY_FIX)

#: conventional commit type → 章节。不在表内的类型直接丢弃（噪声）。
TYPE_TO_CATEGORY: Dict[str, str] = {
    "feat": CATEGORY_FEATURE,
    "fix": CATEGORY_FIX,
    "perf": CATEGORY_IMPROVEMENT,
    "refactor": CATEGORY_IMPROVEMENT,
}

CONVENTIONAL_RE = re.compile(
    r"^(?P<type>[A-Za-z]+)(?:\((?P<scope>[^)]*)\))?!?:\s*(?P<description>.+)$"
)

INSTALLATION_SECTION = """## Installation

### Windows
Download and run the `.exe` or `.msi` installer.

### macOS
Download the `.dmg` file, open it and drag **Neeko** to Applications.

**First launch**: If you see "Neeko is damaged" or "Cannot verify developer":
1. Open Terminal
2. Run: `xattr -cr /Applications/Neeko.app`
3. Open Neeko again

### Linux
Download the `.AppImage` or `.deb` file.
"""


def parse_version(raw: str) -> Optional[Tuple[int, int, int]]:
    """`v1.2.3` / `1.2.3` → `(1, 2, 3)`；非语义化版本返回 None。"""
    text = raw.strip()
    if text.startswith("v"):
        text = text[1:]
    parts = text.split(".")
    if not 1 <= len(parts) <= 3:
        return None
    numbers: List[int] = []
    for part in parts:
        if not part.isdigit():
            return None
        numbers.append(int(part))
    while len(numbers) < 3:
        numbers.append(0)
    return numbers[0], numbers[1], numbers[2]


def classify_subject(subject: str) -> Optional[Tuple[str, str]]:
    """单条 commit 主题 → (章节, 条目文本)；不入正文的返回 None。"""
    match = CONVENTIONAL_RE.match(subject.strip())
    if not match:
        return None
    commit_type = match.group("type").lower()
    category = TYPE_TO_CATEGORY.get(commit_type)
    if category is None:
        return None
    description = match.group("description").strip()
    if not description:
        return None
    scope = (match.group("scope") or "").strip()
    return category, f"{scope}: {description}" if scope else description


def previous_tag(tags: Iterable[str], version: str) -> Optional[str]:
    """小于 `version` 的最新 `v*` tag；没有则 None。"""
    current = parse_version(version)
    if current is None:
        return None
    candidates: List[Tuple[Tuple[int, int, int], str]] = []
    for tag in tags:
        parsed = parse_version(tag)
        if parsed is not None and parsed < current:
            candidates.append((parsed, tag))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0])
    return candidates[-1][1]


def render_body(entries: Dict[str, List[str]], installation: str = INSTALLATION_SECTION) -> str:
    """分类条目 → Release 正文（空章节省略；始终附 Installation 说明）。"""
    sections: List[str] = []
    for category in CATEGORY_ORDER:
        items = entries.get(category) or []
        if not items:
            continue
        lines = [f"## {category}", ""]
        lines.extend(f"- {item}" for item in items)
        sections.append("\n".join(lines))
    sections.append(installation.rstrip("\n"))
    return "\n\n".join(sections) + "\n"


def _git(root: str, argv: Sequence[str]) -> str:
    """执行 git 并以 UTF-8 解码输出。

    Windows runner 的 locale 是 cp1252：不显式指定 encoding 时中文 commit 会解码失败，
    `stdout` 变成 None；`errors="replace"` 保证单个非法字节不会让发布构建整体崩溃。
    """
    result = subprocess.run(
        ["git", "-C", root, *argv],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return result.stdout


def read_version(root: str) -> Optional[str]:
    """从 `src-tauri/tauri.conf.json` 读取当前版本（打包的真实版本源）。"""
    try:
        with open(f"{root}/src-tauri/tauri.conf.json", "r", encoding="utf-8") as handle:
            return str(json.load(handle).get("version") or "") or None
    except (OSError, ValueError):
        return None


def collect_categories(subjects: Iterable[str]) -> Dict[str, List[str]]:
    """提交主题列表 → 按章节分桶（保持入参顺序）。"""
    entries: Dict[str, List[str]] = {category: [] for category in CATEGORY_ORDER}
    for subject in subjects:
        classified = classify_subject(subject)
        if classified is None:
            continue
        category, text = classified
        entries[category].append(text)
    return entries


def build_release_notes(
    root: str,
    *,
    version: Optional[str] = None,
    prev_tag: Optional[str] = None,
    rev_range: Optional[str] = None,
    installation: Optional[str] = None,
) -> str:
    """组合出完整 Release 正文。

    `rev_range` 显式给出时优先；否则由 `version` 与仓库 tag 推出上一版。
    `installation` 为 None 时使用内置 Installation 段（供测试替换）。
    """
    if rev_range is None:
        current = version or read_version(root)
        if not current:
            raise ValueError("cannot determine current version (pass --version)")
        if prev_tag is None:
            tags = [line.strip() for line in _git(root, ["tag", "--list", "v*"]).splitlines()]
            prev_tag = previous_tag(tags, current)
        rev_range = f"{prev_tag}..HEAD" if prev_tag else "HEAD"

    raw = _git(root, ["log", "--no-merges", "--format=%s", rev_range])
    entries = collect_categories(line for line in raw.splitlines() if line.strip())
    return render_body(entries, INSTALLATION_SECTION if installation is None else installation)


def _write_stdout(text: str) -> None:
    """以 UTF-8 写出正文。

    Windows 上 stdout 被重定向到 `$GITHUB_OUTPUT` 时不再是控制台，Python 按 locale
    编码（cp1252）写出，中文会抛 `UnicodeEncodeError`。
    """
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if reconfigure is not None:
        reconfigure(encoding="utf-8")
    sys.stdout.write(text)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="生成 Neeko Release 正文（分类更新内容）")
    parser.add_argument("--root", default=".", help="仓库根目录（默认当前目录）")
    parser.add_argument("--version", default=None, help="当前版本（默认读 tauri.conf.json）")
    parser.add_argument("--prev-tag", default=None, help="上一版 tag（默认自动探测）")
    parser.add_argument("--range", dest="rev_range", default=None, help="显式 git 范围")
    args = parser.parse_args(argv)

    try:
        body = build_release_notes(
            args.root,
            version=args.version,
            prev_tag=args.prev_tag,
            rev_range=args.rev_range,
        )
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        print(f"release_notes: {error}", file=sys.stderr)
        return 1
    _write_stdout(body)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
