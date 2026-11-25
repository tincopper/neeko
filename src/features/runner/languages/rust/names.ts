/**
 * Rust 会话显示名的**唯一构造点**（Run 与 Debug 共用）。
 *
 * 名称形态与 Debug 一致：`<动词> test: <crate>::<用例>` / `<动词> main: <crate>`。
 * crate 名来自清单目录末段 —— 多 crate workspace 里同名用例（`parse_simple`）
 * 只靠方法名无法区分。
 */
import type { TestCaseInfo } from '../../syntax/contract';
import type { SessionVerb } from '../contract';
import { mainSessionLabel, pathSegment } from '../sessionName';

export { pathSegment };

/** Rust 用例的会话名：`<动词> test: <crate>::<用例>`（无 crate 作用域时省略 `::`）。 */
export function rustTestSessionLabel(
  verb: SessionVerb,
  testCase: TestCaseInfo,
  scope?: string,
): string {
  return `${verb} test: ${scope ? `${scope}::` : ''}${testCase.name}`;
}

/** Rust main 的会话名：`<动词> main: <crate>`（形态与退化规则见 `../sessionName`）。 */
export function rustMainSessionLabel(verb: SessionVerb, scope?: string): string {
  return mainSessionLabel(verb, scope);
}
