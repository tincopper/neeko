"""Rust 单测墙钟等待护栏用例 —— 重点是「种一个违规必须被抓到，且测试区域口径正确」。"""
from __future__ import annotations

import unittest

from guards.checks import check_rust_test_wall_clock_waits as subject
from guards.core.contract import ERROR, PASS, VIOLATION
from guards.tests.support import context, make_repo, temp_repo

INLINE_TEST = """\
fn production() {
    std::thread::sleep(std::time::Duration::from_millis(1));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits() {
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
}
"""

EXTERNAL_TEST_MODULE = """\
#[test]
fn waits() {
    std::thread::sleep(std::time::Duration::from_millis(1));
}
"""


class ScanSourceTest(unittest.TestCase):
    def test_inline_cfg_test_wait_is_counted(self):
        count, lines = subject.scan_source(INLINE_TEST)
        self.assertEqual(count, 1)
        self.assertEqual(lines, [11])

    def test_production_wait_is_not_counted(self):
        source = "fn prod() {\n    std::thread::sleep(std::time::Duration::from_millis(1));\n}\n"
        self.assertEqual(subject.scan_source(source)[0], 0)

    def test_external_test_module_file_is_whole_file_region(self):
        self.assertEqual(subject.scan_source(EXTERNAL_TEST_MODULE)[0], 0)
        self.assertEqual(subject.scan_source(EXTERNAL_TEST_MODULE, whole_file=True)[0], 1)

    def test_recv_timeout_and_tokio_timeout_are_counted(self):
        source = (
            "#[cfg(test)]\n"
            "mod tests {\n"
            "    fn a() { rx.recv_timeout(Duration::from_secs(1)); }\n"
            "    fn b() { let _ = tokio::time::timeout(d, f); }\n"
            "}\n"
        )
        self.assertEqual(subject.scan_source(source)[0], 2)

    def test_wait_timeout_identifier_is_not_a_wait(self):
        """`fn wait_timeout(` 与 `clamp_wait_timeout(` 是纯函数，不是等待。"""
        source = (
            "#[cfg(test)]\n"
            "mod tests {\n"
            "    fn a() { let _ = clamp_wait_timeout(None); }\n"
            "    fn wait_timeout() {}\n"
            "}\n"
        )
        self.assertEqual(subject.scan_source(source)[0], 0)

    def test_escape_hatch_allows_wait_under_test(self):
        source = (
            "#[cfg(test)]\n"
            "mod tests {\n"
            "    // @wall-clock-ok 本用例测的就是定时器包装本身\n"
            "    fn a() { std::thread::sleep(Duration::from_millis(1)); }\n"
            "}\n"
        )
        self.assertEqual(subject.scan_source(source)[0], 0)

    def test_commented_out_wait_is_not_a_violation(self):
        source = (
            "#[cfg(test)]\n"
            "mod tests {\n"
            "    // std::thread::sleep(Duration::from_millis(1));\n"
            "    /* rx.recv_timeout(d); */\n"
            "}\n"
        )
        self.assertEqual(subject.scan_source(source)[0], 0)


class EvaluateTest(unittest.TestCase):
    def test_new_file_with_any_wait_is_a_violation(self):
        findings = subject.evaluate({"a.rs": 2}, {"a.rs": [3, 9]}, {})
        self.assertEqual(len(findings), 1)
        self.assertIn("新债止步", findings[0].message)

    def test_exceeding_the_baseline_is_a_violation(self):
        findings = subject.evaluate({"a.rs": 3}, {"a.rs": [1, 2, 3]}, {"a.rs": 2})
        self.assertEqual(len(findings), 1)
        self.assertIn("只许缩小", findings[0].message)

    def test_shrinking_or_unchanged_is_pass(self):
        self.assertEqual(subject.evaluate({"a.rs": 1}, {"a.rs": [1]}, {"a.rs": 2}), [])
        self.assertEqual(subject.evaluate({"a.rs": 2}, {"a.rs": [1, 2]}, {"a.rs": 2}), [])

    def test_zero_wait_file_is_ignored(self):
        self.assertEqual(subject.evaluate({"a.rs": 0}, {}, {"a.rs": 2}), [])


class CheckIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.root = temp_repo(self)

    def run_guard(self, files):
        make_repo(self.root, files)
        return subject.check(context(self.root))

    def test_new_test_file_is_reported_as_violation(self):
        result = self.run_guard({"src-tauri/src/foo.rs": INLINE_TEST})
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(result.findings[0].file, "src-tauri/src/foo.rs")

    def test_production_only_file_passes(self):
        result = self.run_guard(
            {"src-tauri/src/foo.rs": "fn prod() { std::thread::sleep(d); }\n"}
        )
        self.assertEqual(result.verdict, PASS)

    def test_empty_scan_set_is_reported_as_error(self):
        """目录不存在时 scanned=0 —— 由框架判失效，而不是打印 OK。"""
        result = subject.check(context(self.root))
        self.assertEqual(result.verdict, ERROR)
        self.assertEqual(result.scanned, 0)


if __name__ == "__main__":
    unittest.main()
