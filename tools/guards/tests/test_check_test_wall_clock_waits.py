"""墙钟等待护栏用例 —— 重点是「种一个违规必须被抓到」，否则恒绿与失效不可区分。"""
from __future__ import annotations

import unittest

from guards.checks import check_test_wall_clock_waits as subject
from guards.core.contract import PASS, VIOLATION
from guards.tests.support import context, make_repo, temp_repo

TEST_FILE = "src/features/demo/__tests__/demo.test.ts"


class TestWallClockWaitGuardTest(unittest.TestCase):
    def setUp(self):
        self.root = temp_repo(self)

    def run_guard(self, files):
        make_repo(self.root, files)
        return subject.check(context(self.root))

    def test_new_promise_with_set_timeout_is_a_violation(self):
        result = self.run_guard(
            {TEST_FILE: "const tick = () => new Promise((r) => setTimeout(r, 0));\n"}
        )
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(result.findings[0].line, 1)
        self.assertIn("setTimeout", result.findings[0].message)

    def test_multiline_new_promise_with_timer_is_a_violation(self):
        source = (
            "async function run() {\n"
            "  await new Promise((resolve) => {\n"
            "    setTimeout(resolve, 320);\n"
            "  });\n"
            "}\n"
        )
        result = self.run_guard({TEST_FILE: source})
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(result.findings[0].line, 2)

    def test_zero_delay_is_still_a_violation(self):
        """0ms 与 700ms 同罪：前者是「等一拍」，后者是「赌时间」。"""
        result = self.run_guard(
            {TEST_FILE: "await new Promise((resolve) => setTimeout(resolve, 0));\n"}
        )
        self.assertEqual(result.verdict, VIOLATION)

    def test_fake_timers_are_allowed(self):
        result = self.run_guard(
            {TEST_FILE: "await vi.runAllTimersAsync();\nawait vi.advanceTimersByTimeAsync(16);\n"}
        )
        self.assertEqual(result.verdict, PASS)

    def test_set_immediate_is_allowed(self):
        result = self.run_guard(
            {TEST_FILE: "await new Promise<void>((resolve) => setImmediate(resolve));\n"}
        )
        self.assertEqual(result.verdict, PASS)

    def test_escape_hatch_allows_timer_as_subject_under_test(self):
        source = (
            "// @wall-clock-ok 本用例测的就是定时器包装本身\n"
            "const handle = new Promise((r) => setTimeout(r, 25));\n"
        )
        result = self.run_guard({TEST_FILE: source})
        self.assertEqual(result.verdict, PASS)

    def test_commented_out_pattern_is_not_a_violation(self):
        source = (
            "// await new Promise((r) => setTimeout(r, 10));\n"
            "/* await new Promise((r) => setTimeout(r, 10)); */\n"
        )
        result = self.run_guard({TEST_FILE: source})
        self.assertEqual(result.verdict, PASS)

    def test_empty_scan_set_is_reported_as_nothing_checked(self):
        """目录不存在时 scanned=0 —— 由框架判失效，而不是打印 OK。"""
        result = subject.check(context(self.root))
        self.assertEqual(result.scanned, 0)


if __name__ == "__main__":
    unittest.main()