/**
 * TS/JS 会话显示名的**唯一构造点**（Run 与 Debug 共用；本语言无 Debug 通道）。
 *
 * 形态与其它语言一致：`Run test: <文件>:<用例>`。文件段是必须的 ——
 * 同名用例（`adds`）在同一个项目里极常见。
 */
import type { TestCaseInfo } from '../../syntax/contract';
import type { SessionVerb } from '../contract';

/** TS 用例的会话名：`<动词> test: <文件>:<用例>`。 */
export function tsTestSessionLabel(
  verb: SessionVerb,
  testCase: TestCaseInfo,
  filePath: string,
): string {
  return `${verb} test: ${filePath}:${testCase.name}`;
}
