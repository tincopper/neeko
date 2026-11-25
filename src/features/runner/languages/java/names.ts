/**
 * Java 会话显示名的**唯一构造点**（Run 与 Debug 共用）。
 *
 * 名称形态与 Debug 一致：`<动词> test: <FQCN>#<方法>` / `<动词> main: <FQCN>`。
 * 全限定类名是必须的 —— 不同包里的同名类（`ArrayTest`）只靠类简单名无法区分，
 * 而 Run/Debug 两个面板的标签一旦分叉，同一目标就会出现两个不同的名字。
 */
import type { TestCaseInfo } from '../../syntax/contract';
import type { SessionVerb } from '../contract';
import { mainSessionLabel } from '../sessionName';

import { deriveJavaFqcn, javaClassName } from './commands';

/** Java 用例的会话名：`<动词> test: <FQCN>[$(内层类)]#<方法>`。 */
export function javaTestSessionLabel(
  verb: SessionVerb,
  filePath: string,
  testCase: TestCaseInfo,
): string {
  return `${verb} test: ${javaClassName(deriveJavaFqcn(filePath), testCase)}#${testCase.name}`;
}

/** Java main 的会话名：`<动词> main: <FQCN>`。 */
export function javaMainSessionLabel(verb: SessionVerb, filePath: string): string {
  return mainSessionLabel(verb, deriveJavaFqcn(filePath));
}
