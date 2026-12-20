/**
 * Go Debug 目标描述与会话名（包目录经 `go.mod` 边界探测；构建与产物解析在 Rust provider）。
 */
import { runCwdOf, type TestActionContext } from '../../exec/context';
import { runNativeDebug } from '../../exec/nativeDebug';
import type { RunTarget } from '../../runTarget';
import { langIo } from '../io';

import { goMainSessionLabel, goSessionScope, goTestSessionLabel } from './names';
import { goPkgDir } from './pkg';

/** Pure label construction from an already-resolved package scope. */
export function goDebugLabelFor(target: RunTarget, scope?: string): string {
  return target.kind === 'test'
    ? goTestSessionLabel('Debug', target.testCase, scope)
    : goMainSessionLabel('Debug', scope);
}

export async function goDebugLabel(target: RunTarget, ctx: TestActionContext): Promise<string> {
  const goPkg = await goPkgDir(ctx.filePath, runCwdOf(ctx), langIo.fileExists);
  return goDebugLabelFor(target, goSessionScope(goPkg));
}

export async function runGoDebug(
  target: RunTarget,
  ctx: TestActionContext,
  submissionKey?: string,
): Promise<void> {
  const label = await goDebugLabel(target, ctx);
  await runNativeDebug(label, target, ctx, submissionKey);
}
