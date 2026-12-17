"""check_editor_perf_contracts 用例 —— 四条性能契约护栏的正/反证。"""
from __future__ import annotations

import unittest

from guards.checks import check_editor_perf_contracts as subject
from guards.core.contract import PASS, VIOLATION
from guards.tests.support import context, make_repo, temp_repo


class EditorPerfContractsTest(unittest.TestCase):
    def setUp(self):
        self.root = temp_repo(self)

    def run_guard(self, files):
        make_repo(self.root, files)
        return subject.check(context(self.root))

    # ── 判据 1：裸 setTimeout/setInterval ─────────────────────────────
    def test_raw_timer_in_editor_feature_is_violation(self):
        result = self.run_guard(
            {
                "src/features/editor/hooks/newDerived.ts": (
                    "export function f() {\n  setTimeout(() => {}, 300);\n}\n"
                )
            }
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(result.findings[0].line, 2)
        self.assertIn("postEditScheduler", result.findings[0].message)

    def test_allowlisted_timer_file_passes(self):
        result = self.run_guard(
            {
                "src/features/editor/utils/postEditScheduler.ts": (
                    "setTimeout(() => {}, 1);\n"
                )
            }
        )
        self.assertEqual(result.verdict, PASS)

    def test_comment_and_type_reference_do_not_false_positive(self):
        result = self.run_guard(
            {
                "src/features/editor/hooks/ok.ts": (
                    "// setTimeout 只是注释\n"
                    "type T = ReturnType<typeof setTimeout> | null;\n"
                    "export const x: T = null;\n"
                )
            }
        )
        self.assertEqual(result.verdict, PASS)

    # ── 判据 2：updateListener 内布局读 ───────────────────────────────
    def test_layout_read_inside_update_listener_is_violation(self):
        result = self.run_guard(
            {
                "src/features/editor/hooks/badPublisher.ts": (
                    "export const ext = EditorView.updateListener.of((u) => {\n"
                    "  const rect = u.view.coordsAtPos(0);\n"
                    "});\n"
                )
            }
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(result.findings[0].line, 2)
        self.assertIn("coordsAtPos", result.findings[0].message)

    def test_layout_read_outside_listener_or_in_comment_passes(self):
        result = self.run_guard(
            {
                "src/features/editor/hooks/okPublisher.ts": (
                    "// updateListener 内不许 coordsAtPos\n"
                    "const flush = (view) => view.coordsAtPos(0);\n"
                    "export const ext = EditorView.updateListener.of((u) => {\n"
                    "  schedule(flush);\n"
                    "});\n"
                )
            }
        )
        self.assertEqual(result.verdict, PASS)

    # ── 判据 3：editor.css gutter 契约 ────────────────────────────────
    def test_missing_gutter_min_height_rule_is_violation(self):
        result = self.run_guard(
            {"src/styles/components/editor.css": ".cm-editor .cm-content { color: red; }\n"}
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertIn("min-height: 0 !important", result.findings[0].message)

    def test_gutter_min_height_rule_passes(self):
        result = self.run_guard(
            {
                "src/styles/components/editor.css": (
                    "/* 注释里的 .cm-editor .cm-gutter { min-height: 100%; } */\n"
                    ".cm-editor .cm-gutter {\n  min-height: 0 !important;\n}\n"
                )
            }
        )
        self.assertEqual(result.verdict, PASS)

    # ── 判据 4：dev bench 隔离 ────────────────────────────────────────
    def test_static_import_of_perf_bench_in_prod_is_violation(self):
        result = self.run_guard(
            {
                "src/main.tsx": "import { runPerfBench } from '@/dev/editorPerfBench';\n"
            }
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertIn("debugBridge", result.findings[0].message)

    def test_debug_bridge_dynamic_dev_import_passes(self):
        result = self.run_guard(
            {
                "src/app/debugBridge.ts": (
                    "export function installDebugBridge() {\n"
                    "  if (import.meta.env.DEV) {\n"
                    "    void import('@/dev/editorPerfBench').then((m) => m.install());\n"
                    "  }\n"
                    "}\n"
                ),
                "src/dev/editorPerfBench.ts": "export function install() {}\n",
            }
        )
        self.assertEqual(result.verdict, PASS)

    def test_debug_bridge_without_dev_guard_is_violation(self):
        result = self.run_guard(
            {
                "src/app/debugBridge.ts": (
                    "void import('@/dev/editorPerfBench').then((m) => m.install());\n"
                )
            }
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertIn("import.meta.env.DEV", result.findings[0].message)

    def test_empty_repo_scans_zero(self):
        result = self.run_guard({})
        self.assertEqual(result.scanned, 0)


if __name__ == "__main__":
    unittest.main()
