"""`check_search_scope_excludes_build_outputs` 用例。"""
from __future__ import annotations

import unittest

from guards.checks import check_search_scope_excludes_build_outputs as subject
from guards.core.contract import ERROR, PASS, VIOLATION
from guards.tests.support import context, make_repo, temp_repo


def doc(*lines: str) -> str:
    """把若干行包进一个 markdown 围栏代码块。"""
    return "```bash\n" + "\n".join(lines) + "\n```\n"


class SearchScopeTest(unittest.TestCase):
    def setUp(self):
        self.root = temp_repo(self)

    def run_guard(self, files: dict):
        make_repo(self.root, files)
        return subject.check(context(self.root))

    # ── 正例 ────────────────────────────────────────────────────────────
    def test_rg_without_root_scope_passes(self):
        result = self.run_guard({"AGENTS.md": doc('rg "value_to_change"')})
        self.assertEqual(result.verdict, PASS)

    def test_grep_with_include_and_source_subtree_passes(self):
        result = self.run_guard(
            {
                "AGENTS.md": doc(
                    'grep -rn -E "pattern" src/ --include=*.ts --include=*.tsx',
                    'grep -rn -E "pattern" src-tauri/src/ --include=*.rs',
                )
            }
        )
        self.assertEqual(result.verdict, PASS, [f.message for f in result.findings])

    def test_find_with_maxdepth_passes(self):
        result = self.run_guard({"docs/x.md": doc("find src -maxdepth 2 -type f | wc -l")})
        self.assertEqual(result.verdict, PASS)

    def test_grep_with_exclude_dir_passes(self):
        result = self.run_guard({"docs/x.md": doc('grep -rn "x" . --exclude-dir=target')})
        self.assertEqual(result.verdict, PASS)

    def test_prose_mentioning_the_antipattern_is_not_scanned(self):
        # 散文里写反例是必须的（规则正文自己就要举反例）—— 只判围栏代码块
        text = '不要用 `grep -rn "x" .`，会扫进 target/。\n\n' + doc('rg "x"')
        result = self.run_guard({"docs/x.md": text})
        self.assertEqual(result.verdict, PASS, [f.message for f in result.findings])

    def test_line_marked_as_antipattern_is_exempt(self):
        result = self.run_guard(
            {"docs/x.md": doc("# 错误：会把 target/ 全扫一遍", 'grep -rn -E "pattern" .')}
        )
        self.assertEqual(result.verdict, PASS, [f.message for f in result.findings])

    def test_exemption_does_not_leak_to_the_whole_block(self):
        # 标记只在紧邻上一行生效 —— 一个标记免除整块 = 一句注释就能绕过判据
        result = self.run_guard(
            {
                "docs/x.md": doc(
                    "# 错误示例",
                    'grep -rn "a" .',
                    "",
                    'grep -rn "b" .',
                )
            }
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(len(result.findings), 1)
        self.assertEqual(result.findings[0].line, 5)

    # ── 反例（每条都必须红）─────────────────────────────────────────────
    def test_grep_recursive_on_repo_root_is_a_violation(self):
        result = self.run_guard({"AGENTS.md": doc('grep -r "functionName" .')})
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(result.findings[0].file, "AGENTS.md")
        self.assertEqual(result.findings[0].line, 2)
        self.assertIn("target/", result.findings[0].message)

    def test_grep_recursive_on_both_source_trees_is_a_violation(self):
        result = self.run_guard({"AGENTS.md": doc('grep -rn -E "consolePanelOpen" src/ src-tauri/')})
        self.assertEqual(result.verdict, VIOLATION)

    def test_src_only_is_legal_because_it_holds_no_build_outputs(self):
        result = self.run_guard({"docs/x.md": doc('grep -rn "pattern" src/')})
        self.assertEqual(result.verdict, PASS, [f.message for f in result.findings])

    def test_grep_long_form_recursive_is_a_violation(self):
        result = self.run_guard({"docs/x.md": doc('grep --recursive "x" .')})
        self.assertEqual(result.verdict, VIOLATION)

    def test_find_on_repo_root_is_a_violation(self):
        result = self.run_guard({"docs/x.md": doc("find . -type f | wc -l")})
        self.assertEqual(result.verdict, VIOLATION)
        self.assertIn("find", result.findings[0].message)

    def test_spec_tree_is_scanned(self):
        result = self.run_guard(
            {".trellis/spec/guides/index.md": doc('grep -r "value_to_change" .')}
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(result.findings[0].file, ".trellis/spec/guides/index.md")

    # ── 护栏自身健康 ────────────────────────────────────────────────────
    def test_empty_scan_set_is_broken_not_pass(self):
        # 一个实时面文件都没有 = 判据口径失效，必须按 broken 退出（不是「全部通过」）
        result = self.run_guard({})
        self.assertEqual(result.verdict, ERROR)

    def test_unfenced_lines_are_ignored(self):
        # 裸命令行（不在围栏内）不判 —— 判据只覆盖会被照抄的代码块
        result = self.run_guard({"docs/x.md": 'grep -r "x" .\n'})
        self.assertEqual(result.verdict, PASS)
