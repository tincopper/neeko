/**
 * Rust Debug 目标描述与会话名（crate 作用域经清单目录探测；构建与产物解析在 Rust provider）。
 */
import { runCwdOf, type TestActionContext } from '../../exec/context';
import { runNativeDebug } from '../../exec/nativeDebug';
import type { RunTarget } from '../../runTarget';
import { langIo } from '../io';

import { resolveCargoManifestDirForFile } from './manifest';
import { pathSegment, rustMainSessionLabel, rustTestSessionLabel } from './names';

/** Pure label construction from an already-resolved crate scope. */
export function rustDebugLabelFor(target: RunTarget, scope?: string): string {
  return target.kind === 'test'
    ? rustTestSessionLabel('Debug', target.testCase, scope)
    : rustMainSessionLabel('Debug', scope);
}

export async function rustDebugLabel(target: RunTarget, ctx: TestActionContext): Promise<string> {
  const cwd = runCwdOf(ctx);
  const manifestDir = await resolveCargoManifestDirForFile(cwd, ctx.filePath, langIo.fileExists);
  return rustDebugLabelFor(target, pathSegment(manifestDir || cwd));
}

export async function runRustDebug(
  target: RunTarget,
  ctx: TestActionContext,
  submissionKey?: string,
): Promise<void> {
  const label = await rustDebugLabel(target, ctx);
  await runNativeDebug(label, target, ctx, submissionKey);
}
