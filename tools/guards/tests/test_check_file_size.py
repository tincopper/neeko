"""check_file_size 用例 —— 生产源文件规模 ≤500 的 ratchet。

判据不是「一次性全绿」（存量 64 个文件已越线），而是**新债止步、旧债只许缩小**。
夹具走临时仓库树；基线的「已登记路径」取自真实台账（与 check_component_size 同款约定）。

本护栏相对 check_component_size 的独有判据是**净生产码**：Rust 文件里的内联
`#[cfg(test)]` 块不计入。这条必须有用例钉住，否则「把测试搬去 tests.rs」会被
误当成瘦身，而真正搬出内联测试反而看不出收益。
"""
from __future__ import annotations

import pathlib
import unittest
from unittest import mock

from guards.checks import check_file_size as subject
from guards.core.contract import ERROR, PASS, VIOLATION
from guards.core.ledger import LedgerError, load_ledger
from guards.tests.support import context, make_repo, temp_repo


def ledger() -> dict:
    return load_ledger(
        "file_size",
        required_keys=("max_lines", "baseline"),
        allow_empty_keys=("baseline",),
    )


LED = ledger()
MAX_LINES = LED["max_lines"]
BASELINE = LED["baseline"]
# 取一个**基线值真的高于 max_lines** 的条目。不用 next(iter(BASELINE))：
# 那会让「缩小通过」用例的语义随台账内容漂移，最终变成恒绿装饰。
# 债务清零后 baseline 合法为空，此时用 evaluate() 喂一个合成基线继续覆盖 ratchet 判据。
A_BASELINED = next((k for k, v in BASELINE.items() if v > MAX_LINES), None)
SYNTHETIC_BASELINED = "src/shared/utils/Synthetic.ts"
SYNTHETIC_SIZE = MAX_LINES + 1


def ts_body(lines: int) -> str:
    return "".join(f"export const x{i} = {i};\n" for i in range(lines))


def rust_body(prod_lines: int, test_lines: int = 0) -> str:
    """`prod_lines` 行生产码 + 可选的 `test_lines` 行内联 `#[cfg(test)]` 块。"""
    out = [f"pub fn f{i}() {{}}" for i in range(prod_lines)]
    if test_lines:
        out.append("#[cfg(test)]")
        out.append("mod tests {")
        out.extend("    // filler" for _ in range(test_lines - 3))
        out.append("}")
    return "\n".join(out) + "\n"


class FileSizeTest(unittest.TestCase):
    def test_new_rust_file_over_limit_is_a_violation(self):
        root = temp_repo(self)
        make_repo(root, {"src-tauri/src/domain/big.rs": rust_body(MAX_LINES + 1)})
        result = subject.check(context(root))
        self.assertEqual(result.verdict, VIOLATION)
        self.assertTrue(any("红线" in f.message for f in result.findings))

    def test_new_rust_file_at_limit_passes(self):
        root = temp_repo(self)
        make_repo(root, {"src-tauri/src/domain/ok.rs": rust_body(MAX_LINES)})
        self.assertEqual(subject.check(context(root)).verdict, PASS)

    def test_new_ts_file_over_limit_is_a_violation(self):
        root = temp_repo(self)
        make_repo(root, {"src/shared/utils/big.ts": ts_body(MAX_LINES + 1)})
        self.assertEqual(subject.check(context(root)).verdict, VIOLATION)

    def test_baselined_file_at_recorded_size_passes(self):
        if A_BASELINED is None:
            self.assertEqual(
                subject.evaluate(
                    [(SYNTHETIC_BASELINED, SYNTHETIC_SIZE)],
                    {SYNTHETIC_BASELINED: SYNTHETIC_SIZE},
                    MAX_LINES,
                ),
                [],
            )
            return
        root = temp_repo(self)
        make_repo(root, {A_BASELINED: ts_body(BASELINE[A_BASELINED])})
        self.assertEqual(subject.check(context(root)).verdict, PASS)

    def test_baselined_file_shrinking_passes(self):
        if A_BASELINED is None:
            shrunk = SYNTHETIC_SIZE - 1
            self.assertEqual(
                subject.evaluate(
                    [(SYNTHETIC_BASELINED, shrunk)],
                    {SYNTHETIC_BASELINED: SYNTHETIC_SIZE},
                    MAX_LINES,
                ),
                [],
            )
            return
        root = temp_repo(self)
        shrunk = BASELINE[A_BASELINED] - 1
        assert shrunk > MAX_LINES, "夹具失效：该值必须仍在 max_lines 之上才谈得上 ratchet"
        make_repo(root, {A_BASELINED: ts_body(shrunk)})
        self.assertEqual(subject.check(context(root)).verdict, PASS)

    def test_baselined_file_growing_is_a_violation(self):
        if A_BASELINED is None:
            result = subject.evaluate(
                [(SYNTHETIC_BASELINED, SYNTHETIC_SIZE + 1)],
                {SYNTHETIC_BASELINED: SYNTHETIC_SIZE},
                MAX_LINES,
            )
            self.assertEqual(len(result), 1)
            self.assertIn("基线", result[0].message)
            return
        root = temp_repo(self)
        make_repo(root, {A_BASELINED: ts_body(BASELINE[A_BASELINED] + 1)})
        result = subject.check(context(root))
        self.assertEqual(result.verdict, VIOLATION)
        self.assertTrue(any("基线" in f.message for f in result.findings))

    def test_inline_rust_tests_do_not_count_toward_limit(self):
        """生产码 400 + 内联测试 200 = 600 行物理行，但净生产码 400 → 通过。"""
        root = temp_repo(self)
        make_repo(root, {"src-tauri/src/domain/mixed.rs": rust_body(400, 200)})
        result = subject.check(context(root))
        self.assertEqual(result.verdict, PASS)
        self.assertEqual(subject._net_lines(root / "src-tauri/src/domain/mixed.rs"), 400)

    def test_inline_rust_test_counting_is_not_fooled_by_cfg_not_test(self):
        """`#[cfg(not(test))]` 是生产码门控，不能被当成测试块减掉。"""
        self.assertFalse(subject._is_cfg_test("#[cfg(not(test))]"))
        self.assertTrue(subject._is_cfg_test("#[cfg(test)]"))
        self.assertTrue(subject._is_cfg_test('#[cfg(all(test, target_os = "windows"))]'))

    def test_test_files_are_not_counted(self):
        root = temp_repo(self)
        make_repo(
            root,
            {
                "src/shared/utils/__tests__/Big.test.ts": ts_body(MAX_LINES + 50),
                "src/shared/utils/Big.test.tsx": ts_body(MAX_LINES + 50),
                "src-tauri/src/domain/big/tests.rs": rust_body(MAX_LINES + 50),
                "src-tauri/src/domain/big/manager_tests.rs": rust_body(MAX_LINES + 50),
            },
        )
        self.assertEqual(subject.check(context(root)).verdict, PASS)

    def test_components_and_hooks_are_owned_by_the_300_line_guard(self):
        """components/hooks 由 check_component_size 管辖，本护栏不得重复记账。"""
        root = temp_repo(self)
        make_repo(
            root,
            {
                "src/features/x/components/Big.tsx": ts_body(MAX_LINES + 1),
                "src/features/x/hooks/useBig.ts": ts_body(MAX_LINES + 1),
            },
        )
        self.assertEqual(subject.check(context(root)).verdict, PASS)

    def test_scanned_counts_production_files(self):
        root = temp_repo(self)
        make_repo(
            root,
            {
                "src-tauri/src/domain/a.rs": rust_body(10),
                "src/shared/utils/b.ts": ts_body(10),
                "src/shared/utils/__tests__/b.test.ts": ts_body(10),
            },
        )
        result = subject.check(context(root))
        self.assertEqual(result.scanned, 2)

    def test_missing_ledger_is_a_guard_error(self):
        def boom(name, required_keys=(), allow_empty_keys=()):
            raise LedgerError("台账 file_size 缺失")

        with mock.patch.object(subject, "load_ledger", side_effect=boom):
            result = subject.check(context(pathlib.Path(".")))
        self.assertEqual(result.verdict, ERROR)


if __name__ == "__main__":
    unittest.main()
