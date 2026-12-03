"""平台类型泄漏护栏用例（回归来源：`std::os::fd` 在 Windows 上不存在，macOS/Linux 全绿）。

三条维度：通用文件 vs 平台文件、门控匹配 vs 不匹配、注释/字符串 vs 真引用。
"""
from __future__ import annotations

import pathlib
import unittest

from guards.checks import check_platform_type_leaks as subject
from guards.core.contract import PASS, VIOLATION
from guards.tests.support import context, make_repo, temp_repo

GENERAL = "src-tauri/src/terminal/services.rs"
FOREGROUND_MOD = "src-tauri/src/platform/foreground/mod.rs"
FOREGROUND_UNIX = "src-tauri/src/platform/foreground/unix.rs"
FOREGROUND_DEFAULT = "src-tauri/src/platform/foreground/default.rs"
JOB_OBJECT = "src-tauri/src/common/utils/job_object.rs"
UTILS_MOD = "src-tauri/src/common/utils/mod.rs"


class PlatformTypeLeaksTest(unittest.TestCase):
    def setUp(self):
        self.root = temp_repo(self)

    def run_guard(self, files: dict):
        make_repo(self.root, files)
        return subject.check(context(self.root))

    # ── 通用文件：无门控 / 门控不匹配都是违规 ──────────────────────────────

    def test_ungated_unix_path_in_a_general_file_is_a_violation(self):
        result = self.run_guard(
            {GENERAL: "fn watch(fd: Option<std::os::fd::RawFd>) {}\n"}
        )
        self.assertEqual(result.verdict, VIOLATION, result.findings)
        self.assertEqual(result.findings[0].line, 1)
        self.assertIn("std::os::fd", result.findings[0].message)

    def test_the_gate_must_include_the_platform_the_path_belongs_to(self):
        # `#[cfg(windows)]` 里写 unix 路径：集合不相交，照样编译不过。
        result = self.run_guard(
            {
                GENERAL: (
                    "#[cfg(windows)]\n"
                    "fn handle() -> std::os::unix::fs::Permissions {\n"
                    "    unimplemented!()\n"
                    "}\n"
                )
            }
        )
        self.assertEqual(result.verdict, VIOLATION, result.findings)
        self.assertIn("std::os::unix", result.findings[0].message)

    def test_statement_level_gate_that_drops_the_path_is_a_violation(self):
        # 2026-12 的真实形态：`#[cfg(not(unix))]` 的 let 里写 Unix 类型。
        result = self.run_guard(
            {
                GENERAL: (
                    "fn run() {\n"
                    "    #[cfg(not(unix))]\n"
                    "    let target: Option<std::os::fd::RawFd> = None;\n"
                    "}\n"
                )
            }
        )
        self.assertEqual(result.verdict, VIOLATION, result.findings)

    # ── 通用文件：门控覆盖住就是合法 ────────────────────────────────────

    def test_a_matching_item_gate_is_accepted(self):
        result = self.run_guard(
            {
                GENERAL: (
                    "#[cfg(unix)]\n"
                    "fn watch(fd: Option<std::os::fd::RawFd>) {}\n"
                )
            }
        )
        self.assertEqual(result.verdict, PASS, result.findings)

    def test_an_item_level_gate_on_a_parameter_is_accepted(self):
        # `terminal/services.rs` 的合法形态：多行签名里给**单个参数**加门控。
        result = self.run_guard(
            {
                GENERAL: (
                    "fn spawn(\n"
                    "    id: &str,\n"
                    "    #[cfg(unix)] fd: Option<std::os::fd::RawFd>,\n"
                    ") {}\n"
                )
            }
        )
        self.assertEqual(result.verdict, PASS, result.findings)

    # ── 平台文件：挂载门控是文件级事实 ──────────────────────────────────

    def test_a_platform_file_mounted_under_its_own_gate_is_accepted(self):
        result = self.run_guard(
            {
                FOREGROUND_MOD: (
                    "#[cfg(unix)]\n"
                    "mod unix;\n"
                    "#[cfg(unix)]\n"
                    "pub use unix::*;\n"
                ),
                FOREGROUND_UNIX: (
                    "use std::os::fd::RawFd;\n"
                    "\n"
                    "pub fn probe(fd: RawFd) -> Option<bool> {\n"
                    "    None\n"
                    "}\n"
                ),
            }
        )
        self.assertEqual(result.verdict, PASS, result.findings)

    def test_a_non_target_stub_may_not_use_the_target_platform_path(self):
        # 2026-12 的真实事故：`default.rs`（`#[cfg(not(unix))]`）顶层 use 了 Unix 路径。
        result = self.run_guard(
            {
                FOREGROUND_MOD: (
                    "#[cfg(unix)]\n"
                    "mod unix;\n"
                    "#[cfg(not(unix))]\n"
                    "mod default;\n"
                ),
                FOREGROUND_DEFAULT: "use std::os::fd::RawFd;\n\npub fn probe(_fd: RawFd) {}\n",
            }
        )
        self.assertEqual(result.verdict, VIOLATION, result.findings)
        self.assertEqual(result.findings[0].file, FOREGROUND_DEFAULT)

    def test_a_platform_exclusive_module_mounted_by_cfg_is_accepted(self):
        # spec 的豁免（「平台专属独立模块等效于 platform/<theme>/」）的机器形态：
        # 门控来自**父模块的声明**，文件内不需要逐 item 再门控一次。
        result = self.run_guard(
            {
                UTILS_MOD: "pub mod job_object;\n",
                JOB_OBJECT: (
                    "use std::os::windows::io::RawHandle;\n"
                    "\n"
                    "pub fn make(handle: RawHandle) {}\n"
                ),
            }
        )
        self.assertEqual(result.verdict, VIOLATION, result.findings)

    def test_the_same_module_mounted_under_a_platform_gate_is_accepted(self):
        result = self.run_guard(
            {
                UTILS_MOD: "#[cfg(windows)]\npub mod job_object;\n",
                JOB_OBJECT: (
                    "use std::os::windows::io::RawHandle;\n"
                    "\n"
                    "pub fn make(handle: RawHandle) {}\n"
                ),
            }
        )
        self.assertEqual(result.verdict, PASS, result.findings)

    # ── 注释与字符串不是引用 ──────────────────────────────────────────

    def test_mentions_in_comments_and_strings_are_not_references(self):
        result = self.run_guard(
            {
                GENERAL: (
                    "//! 禁止 `std::os::fd`：Windows 上没有这个模块。\n"
                    "// 同上：std::os::unix 也不行。\n"
                    "const HINT: &str = \"std::os::windows\";\n"
                )
            }
        )
        self.assertEqual(result.verdict, PASS, result.findings)


if __name__ == "__main__":
    unittest.main()
