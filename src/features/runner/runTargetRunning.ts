/**
 * 运行目标（RunTarget）的运行态判定 —— gutter 执行按钮转圈/禁用的唯一事实源。
 *
 * 一个目标有两种「正在执行」：
 * - Debug：debug store 里有同 `submissionKey` 的 live 会话（键由 `debugSubmissionKey`
 *   唯一 mint，本模块只消费不重算格式）；
 * - Run：testResults store 里该用例状态为 `running`（含文件级 running 占位，语义与
 *   gutter 状态图标同源的 `statusForCase`）。
 *
 * `runningSignatureForFile` 是给 editor gutter 的刷新信号：把本项目全部 live 提交键
 * 与本文件 testResults 版本拼成一个稳定字符串——会话启停（Debug）或结果版本推进
 * （Run）时变化，无关文件的结果变化不变。console 行推送不改变 live 键集合，
 * 因此签名在输出洪流期间保持稳定，不会触发 gutter 反复重建。
 */
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { debugSubmissionKey, debugSubmissionKeyFile } from './exec/launch';
import type { RunTarget } from './runTarget';
import { hasLiveSubmission, isLiveDebugSession } from './store/debug/sessionSelectors';
import { useDebugStore } from './store/debugStore';
import { statusForCase, testResultsFileKey, useTestResultsStore } from './store/testResults';

/** 该目标当前是否正在执行（Debug live 会话或 Run 结果流 running）。 */
export function isRunTargetRunning(
  projectId: ProjectId,
  filePath: string,
  target: RunTarget,
): boolean {
  const submissionKey = debugSubmissionKey(target, { projectId, filePath });
  if (hasLiveSubmission(useDebugStore.getState(), projectId, submissionKey)) return true;
  return (
    target.kind === 'test' &&
    statusForCase(projectId, filePath, target.testCase.name)?.status === 'running'
  );
}

/**
 * gutter 刷新信号：本文件 live 提交键集合 + 本文件结果版本（变化 ⇒ 某目标运行态翻转）。
 * 按提交键所属文件收窄（解析由 `debugSubmissionKeyFile` 同源提供）：别的文件启停调试
 * 不触发本文件 gutter 重建。
 */
export function runningSignatureForFile(projectId: ProjectId, filePath: string): string {
  const debugKeys = Object.values(useDebugStore.getState().sessionsById)
    .filter((record) => record.info.projectId === projectId && isLiveDebugSession(record.info))
    .flatMap((record) => (record.submissionKey ? [record.submissionKey] : []))
    .filter((key) => debugSubmissionKeyFile(key) === filePath)
    .sort()
    .join('\u0000');
  const version =
    useTestResultsStore.getState().versions[testResultsFileKey(projectId, filePath)] ?? 0;
  return `${debugKeys}\u0001${version}`;
}
