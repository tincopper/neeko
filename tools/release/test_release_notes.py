"""`tools/release/release_notes.py` 的单测（标准库 unittest，无第三方依赖）。

运行：
    python3 -m unittest tools/release/test_release_notes.py
"""

from __future__ import annotations

import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import List
from unittest import mock

import importlib.util

_SPEC = importlib.util.spec_from_file_location(
    "release_notes", Path(__file__).resolve().parent / "release_notes.py"
)
assert _SPEC is not None and _SPEC.loader is not None
release_notes = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(release_notes)

CATEGORY_FEATURE = release_notes.CATEGORY_FEATURE
CATEGORY_IMPROVEMENT = release_notes.CATEGORY_IMPROVEMENT
CATEGORY_FIX = release_notes.CATEGORY_FIX


def _git(root: str, *args: str) -> str:
    """在夹具仓库里执行 git（身份与签名全部就地注入，不依赖宿主配置）。"""
    env = dict(os.environ)
    env.update(
        {
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.com",
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
        }
    )
    result = subprocess.run(
        ["git", "-C", root, "-c", "commit.gpgsign=false", *args],
        check=True,
        capture_output=True,
        text=True,
        env=env,
    )
    return result.stdout


def _make_repo(root: str, subjects: List[str]) -> None:
    """用给定 commit 主题建一个最小仓库（每个主题一次提交）。"""
    _git(root, "init", "--quiet", "--initial-branch=main")
    for index, subject in enumerate(subjects):
        target = Path(root) / f"file-{index}.txt"
        target.write_text(f"{index}\n", encoding="utf-8")
        _git(root, "add", target.name)
        _git(root, "commit", "--quiet", "-m", subject)


class ParseVersionTests(unittest.TestCase):
    def test_strips_v_prefix(self) -> None:
        self.assertEqual(release_notes.parse_version("v1.0.16"), (1, 0, 16))

    def test_pads_missing_segments(self) -> None:
        self.assertEqual(release_notes.parse_version("1.2"), (1, 2, 0))

    def test_rejects_non_numeric_and_too_many_segments(self) -> None:
        self.assertIsNone(release_notes.parse_version("nightly"))
        self.assertIsNone(release_notes.parse_version("1.2.3.4"))
        self.assertIsNone(release_notes.parse_version("1.x.3"))


class ClassifySubjectTests(unittest.TestCase):
    def test_feature_with_scope_keeps_scope_prefix(self) -> None:
        self.assertEqual(
            release_notes.classify_subject("feat(git): add commit context menu"),
            (CATEGORY_FEATURE, "git: add commit context menu"),
        )

    def test_fix_without_scope(self) -> None:
        self.assertEqual(
            release_notes.classify_subject("fix: keep drafts per workspace"),
            (CATEGORY_FIX, "keep drafts per workspace"),
        )

    def test_breaking_marker_is_not_part_of_text(self) -> None:
        self.assertEqual(
            release_notes.classify_subject("feat!: drop legacy channel"),
            (CATEGORY_FEATURE, "drop legacy channel"),
        )

    def test_type_case_is_insensitive(self) -> None:
        self.assertEqual(
            release_notes.classify_subject("Feat(UI): uppercase type"),
            (CATEGORY_FEATURE, "UI: uppercase type"),
        )

    def test_perf_and_refactor_are_improvements(self) -> None:
        self.assertEqual(
            release_notes.classify_subject("perf(lsp): cache capabilities"),
            (CATEGORY_IMPROVEMENT, "lsp: cache capabilities"),
        )
        self.assertEqual(
            release_notes.classify_subject("refactor(core)!: unify exec"),
            (CATEGORY_IMPROVEMENT, "core: unify exec"),
        )

    def test_noise_types_and_non_conventional_are_dropped(self) -> None:
        for subject in (
            "chore: record journal",
            "chore(release): v1.0.16",
            "docs(spec): record invariants",
            "test(git): cover rewrite",
            "ci: bump cargo cache",
            "style: format",
            "Merge branch 'feat/x'",
            "random non-conventional message",
            "feat:",
        ):
            with self.subTest(subject=subject):
                self.assertIsNone(release_notes.classify_subject(subject))


class PreviousTagTests(unittest.TestCase):
    def test_picks_latest_tag_below_current_version(self) -> None:
        tags = ["v1.0.16", "v1.0.15", "v1.0.9", "v1.0.10"]
        self.assertEqual(release_notes.previous_tag(tags, "1.0.16"), "v1.0.15")
        self.assertEqual(release_notes.previous_tag(tags, "1.0.17"), "v1.0.16")
        self.assertEqual(release_notes.previous_tag(tags, "1.0.10"), "v1.0.9")

    def test_returns_none_when_no_tag_is_older(self) -> None:
        self.assertIsNone(release_notes.previous_tag([], "1.0.16"))
        self.assertIsNone(release_notes.previous_tag(["v1.0.16"], "1.0.16"))
        self.assertIsNone(release_notes.previous_tag(["v1.0.16"], "1.0.1"))

    def test_ignores_unparseable_tags(self) -> None:
        self.assertEqual(release_notes.previous_tag(["nightly", "v1.0.15"], "1.0.16"), "v1.0.15")


class RenderBodyTests(unittest.TestCase):
    def test_sections_follow_fixed_order_and_omit_empty_categories(self) -> None:
        body = release_notes.render_body(
            {
                CATEGORY_FEATURE: ["a"],
                CATEGORY_IMPROVEMENT: [],
                CATEGORY_FIX: ["b"],
            }
        )
        self.assertIn("## 新功能\n\n- a", body)
        self.assertIn("## 修复\n\n- b", body)
        self.assertNotIn("## 改进", body)
        self.assertLess(body.index("## 新功能"), body.index("## 修复"))
        self.assertLess(body.index("## 修复"), body.index("## Installation"))
        self.assertTrue(body.endswith("\n"))

    def test_installation_is_always_present_even_without_entries(self) -> None:
        body = release_notes.render_body({category: [] for category in release_notes.CATEGORY_ORDER})
        self.assertTrue(body.startswith("## Installation"))
        self.assertIn("### Linux", body)

    def test_custom_installation_text_replaces_builtin(self) -> None:
        body = release_notes.render_body({}, installation="## Installation\n\ncustom")
        self.assertEqual(body, "## Installation\n\ncustom\n")


class CollectCategoriesTests(unittest.TestCase):
    def test_keeps_input_order_and_drops_noise(self) -> None:
        entries = release_notes.collect_categories(
            ["fix(git): second", "chore: noise", "feat: first", "feat: third"]
        )
        self.assertEqual(entries[CATEGORY_FEATURE], ["first", "third"])
        self.assertEqual(entries[CATEGORY_FIX], ["git: second"])
        self.assertEqual(entries[CATEGORY_IMPROVEMENT], [])


class GitIntegrationTests(unittest.TestCase):
    def test_range_starts_after_previous_tag(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            _make_repo(
                root,
                [
                    "feat(old): shipped in 1.0.0",
                    "chore: release v1.0.0",
                ],
            )
            _git(root, "tag", "v1.0.0")
            _make_repo_commit(root, "feat(git): add log panel")
            _make_repo_commit(root, "chore: record journal")
            _make_repo_commit(root, "fix: isolate drafts")

            body = release_notes.build_release_notes(root, version="1.0.1")

            self.assertIn("## 新功能\n\n- git: add log panel", body)
            self.assertIn("## 修复\n\n- isolate drafts", body)
            self.assertNotIn("shipped in 1.0.0", body)
            self.assertNotIn("record journal", body)
            self.assertIn("## Installation", body)

    def test_without_previous_tag_uses_full_history(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            _make_repo(root, ["feat(core): first commit"])
            body = release_notes.build_release_notes(root, version="1.0.0")
            self.assertIn("- core: first commit", body)

    def test_read_version_from_tauri_conf(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            conf_dir = Path(root) / "src-tauri"
            conf_dir.mkdir()
            (conf_dir / "tauri.conf.json").write_text(
                json.dumps({"version": "2.3.4"}), encoding="utf-8"
            )
            self.assertEqual(release_notes.read_version(root), "2.3.4")


class GitDecodingTests(unittest.TestCase):
    def test_git_output_uses_explicit_utf8_decoding(self) -> None:
        """Windows runner 的 locale 是 cp1252，中文 commit 必须以 UTF-8 解码。"""
        completed = subprocess.CompletedProcess(
            args=["git"], returncode=0, stdout="fix: 修复\n"
        )
        with mock.patch.object(release_notes.subprocess, "run", return_value=completed) as run:
            output = release_notes._git("/repo", ["log", "--format=%s"])

        self.assertEqual(output, "fix: 修复\n")
        kwargs = run.call_args.kwargs
        self.assertEqual(kwargs.get("encoding"), "utf-8")
        self.assertEqual(kwargs.get("errors"), "replace")


class MainStdoutEncodingTests(unittest.TestCase):
    def test_main_writes_utf8_when_stdout_locale_is_cp1252(self) -> None:
        """Windows 重定向到 $GITHUB_OUTPUT 时 stdout 默认 cp1252，中文正文不能抛错。"""
        with tempfile.TemporaryDirectory() as root:
            _make_repo(root, ["feat(lsp): 外部库源码导航"])
            buffer = io.BytesIO()
            stream = io.TextIOWrapper(buffer, encoding="cp1252")
            with mock.patch.object(release_notes.sys, "stdout", stream):
                code = release_notes.main(["--root", root, "--range", "HEAD"])
            stream.flush()
            raw = buffer.getvalue()

        self.assertEqual(code, 0)
        text = raw.decode("utf-8")
        self.assertIn("## 新功能", text)
        self.assertIn("外部库源码导航", text)


def _make_repo_commit(root: str, subject: str) -> None:
    """在已初始化的夹具仓库里追加上一次提交。"""
    index = len(list(Path(root).glob("file-*.txt")))
    target = Path(root) / f"file-{index}.txt"
    target.write_text(f"{index}\n", encoding="utf-8")
    _git(root, "add", target.name)
    _git(root, "commit", "--quiet", "-m", subject)


if __name__ == "__main__":
    unittest.main()
