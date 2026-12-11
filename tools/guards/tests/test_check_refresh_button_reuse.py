"""`check_refresh_button_reuse` 用例。"""
from __future__ import annotations

import unittest

from guards.checks import check_refresh_button_reuse as subject
from guards.core.contract import ERROR, PASS, VIOLATION
from guards.tests.support import context, make_repo, temp_repo


class RefreshButtonReuseGuardTest(unittest.TestCase):
    def setUp(self):
        self.root = temp_repo(self)

    def run_guard(self, files):
        make_repo(self.root, files)
        return subject.check(context(self.root))

    def test_shared_component_is_the_allowed_implementation(self):
        result = self.run_guard(
            {
                "src/shared/components/RefreshIconButton.tsx": """
                    <button aria-label=\"Refresh\"><RefreshCw /></button>
                """,
                "src/features/file/FilesPanel.tsx": """
                    <RefreshIconButton label=\"Refresh file tree\" refreshing={loading} />
                """,
            }
        )
        self.assertEqual(result.verdict, PASS)

    def test_hand_rolled_refresh_button_is_a_violation(self):
        result = self.run_guard(
            {
                "src/features/file/FilesPanel.tsx": """
                    <button title=\"Refresh file tree\">
                      <RefreshCw />
                    </button>
                """,
            }
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertIn("RefreshIconButton", result.findings[0].message)

    def test_button_component_with_reload_label_is_a_violation(self):
        result = self.run_guard(
            {
                "src/features/team/TeamPanel.tsx": """
                    <Button aria-label=\"Reload team snapshot\">
                      <RotateCw />
                    </Button>
                """,
            }
        )
        self.assertEqual(result.verdict, VIOLATION)

    def test_sync_and_restart_icons_are_out_of_scope(self):
        result = self.run_guard(
            {
                "src/shared/components/nav/TagGroupRail.tsx": """
                    <button title=\"Sync to agents\"><RefreshCw /></button>
                """,
                "src/features/status-bar/LspStatusSection.tsx": """
                    <button title=\"Restart server\"><RefreshCw /></button>
                """,
            }
        )
        self.assertEqual(result.verdict, PASS)

    def test_empty_scan_set_is_an_error(self):
        result = subject.check(context(self.root))
        self.assertEqual(result.verdict, ERROR)
