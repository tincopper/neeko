/**
 * Go 会话显示名的**唯一构造点**（Run 与 Debug 共用）。
 *
 * 名称形态与 Debug 一致：`<动词> <种类>: <包目录>.<用例>` / `<动词> main: <包目录>`。
 * 为什么必须带包目录：不同包里的同名用例（`TestAdd`）只靠方法名无法区分 ——
 * Console / Debug 两个面板的标签会变成两个一模一样的选项。
 *
 * Run 与 Debug 用同一函数、只换动词：此前 Run 走的是「配置名 → 回退命令」，
 * 拿不到语言名就退化成整行 shell 命令，与 Debug 的显示口径彻底分叉。
 */
import type { TestCaseInfo } from '../../syntax/contract';
import type { SessionVerb } from '../contract';
import { mainSessionLabel } from '../sessionName';

/**
 * Go 包目录 → 会话作用域；根包（`.` / 空）返回 undefined（不前缀）。
 *
 * 调用方传的是 `goPkgDir` 的产物，可能带 `./` 前缀。
 */
export function goSessionScope(goPkg: string | null | undefined): string | undefined {
  if (!goPkg) return undefined;
  const trimmed = goPkg.replace(/^\.\//, '').replace(/[/\\]+$/, '');
  return trimmed === '' || trimmed === '.' ? undefined : trimmed;
}

/** Go 用例 / 基准的会话名：`<动词> test|benchmark: <包>.<用例>`。 */
export function goTestSessionLabel(
  verb: SessionVerb,
  testCase: TestCaseInfo,
  scope?: string,
): string {
  const kind = testCase.variant === 'benchmark' ? 'benchmark' : 'test';
  const qualified = scope ? `${scope}.${testCase.name}` : testCase.name;
  return `${verb} ${kind}: ${qualified}`;
}

/** Go main 的会话名：`<动词> main: <包目录>`（形态与退化规则见 `../sessionName`）。 */
export function goMainSessionLabel(verb: SessionVerb, scope?: string): string {
  return mainSessionLabel(verb, scope);
}
