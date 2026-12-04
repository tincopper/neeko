"""check_version_consistency 用例 —— 四处版本必须同源。

夹具里的四份文件就是发布脚本实际要同步的那四份；Cargo.lock 那一份正是 1.0.14 发布时
漏进提交的那一个，因此它的漂移必须有独立用例。
"""
from __future__ import annotations

import unittest

from guards.checks import check_version_consistency as subject
from guards.core.contract import ERROR, PASS, VIOLATION
from guards.tests.support import context, make_repo, temp_repo

PACKAGE_JSON = '{\n  "name": "neeko",\n  "version": "1.0.14"\n}\n'
TAURI_CONF = '{\n  "version": "1.0.14"\n}\n'
CARGO_TOML = (
    "[package]\n"
    'name = "neeko"\n'
    'version = "1.0.14"\n'
    'edition = "2021"\n'
    "\n"
    "[dependencies]\n"
    'anyhow = "1"\n'
)
CARGO_LOCK = (
    "version = 4\n"
    "\n"
    "[[package]]\n"
    'name = "neeko"\n'
    'version = "1.0.14"\n'
    "dependencies = [\n"
    ' "anyhow",\n'
    "]\n"
    "\n"
    "[[package]]\n"
    'name = "anyhow"\n'
    'version = "1.0.86"\n'
)


def files(**overrides: str) -> dict:
    base = {
        subject.PACKAGE_JSON: PACKAGE_JSON,
        subject.TAURI_CONF: TAURI_CONF,
        subject.CARGO_TOML: CARGO_TOML,
        subject.CARGO_LOCK: CARGO_LOCK,
    }
    base.update(overrides)
    return base


class VersionConsistencyTest(unittest.TestCase):
    def setUp(self):
        self.root = temp_repo(self)

    def run_guard(self, **overrides: str):
        make_repo(self.root, files(**overrides))
        return subject.check(context(self.root))

    def test_four_agreeing_versions_pass(self):
        result = self.run_guard()
        self.assertEqual(result.verdict, PASS)
        self.assertIn("1.0.14", result.metrics)

    def test_lockfile_drift_is_a_violation(self):
        """1.0.14 事故：Cargo.lock 停在旧版本，发布提交里没有它。"""
        result = self.run_guard(**{subject.CARGO_LOCK: CARGO_LOCK.replace("1.0.14", "1.0.13", 1)})
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual(result.findings[0].file, subject.CARGO_LOCK)
        self.assertIn("1.0.13", result.findings[0].message)

    def test_tauri_conf_drift_is_a_violation(self):
        result = self.run_guard(**{subject.TAURI_CONF: '{\n  "version": "1.0.13"\n}\n'})
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual([f.file for f in result.findings], [subject.TAURI_CONF])

    def test_cargo_toml_drift_is_a_violation(self):
        result = self.run_guard(**{subject.CARGO_TOML: CARGO_TOML.replace("1.0.14", "1.1.0")})
        self.assertEqual(result.verdict, VIOLATION)
        self.assertEqual([f.file for f in result.findings], [subject.CARGO_TOML])

    def test_version_line_outside_the_package_section_is_ignored(self):
        """`[package.metadata.*]` 里也可能出现 version 行，它不是 crate 版本。"""
        toml = CARGO_TOML + '\n[package.metadata.release]\nversion = "9.9.9"\n'
        self.assertEqual(self.run_guard(**{subject.CARGO_TOML: toml}).verdict, PASS)

    def test_lock_lookup_matches_the_package_name_exactly(self):
        """`neeko-utils` 这类前缀相同的包不得被当成 workspace 包。"""
        lock = CARGO_LOCK.replace(
            "[[package]]\n" 'name = "anyhow"',
            '[[package]]\nname = "neeko-utils"\nversion = "0.1.0"\n\n[[package]]\n' 'name = "anyhow"',
        )
        self.assertEqual(self.run_guard(**{subject.CARGO_LOCK: lock}).verdict, PASS)

    def test_missing_lockfile_is_an_infra_failure(self):
        make_repo(self.root, files())
        (self.root / subject.CARGO_LOCK).unlink()
        result = subject.check(context(self.root))
        self.assertEqual(result.verdict, ERROR)
        self.assertIn(subject.CARGO_LOCK, result.error)

    def test_unparsable_package_json_is_an_infra_failure(self):
        result = self.run_guard(**{subject.PACKAGE_JSON: '{ "version": }\n'})
        self.assertEqual(result.verdict, ERROR)
        self.assertIn(subject.PACKAGE_JSON, result.error)


if __name__ == "__main__":
    unittest.main()
