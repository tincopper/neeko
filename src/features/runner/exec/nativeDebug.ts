/**
 * native Debug operation submission (shared Rust/Go entry).
 *
 * Build and artifact resolution now happen in the backend attempt pipeline;
 * this module only builds the semantic request and submits it through the
 * debug operation store action.
 */
import { useDebugStore } from '@/features/runner/store/debugStore';

import { nativeRequestOf } from '../debug/mapping';
import type { RunTarget } from '../runTarget';

import type { TestActionContext } from './context';
import { failDebugSession } from './debugConsole';

export async function runNativeDebug(
  label: string,
  target: RunTarget,
  ctx: TestActionContext,
  submissionKey?: string,
): Promise<void> {
  const request = nativeRequestOf(
    target,
    ctx,
    submissionKey ?? `${ctx.projectId}|native|${ctx.filePath}`,
    label,
  );
  const buildLabel = target.kind === 'test' ? 'Building test binary…' : 'Building main binary…';
  try {
    await useDebugStore.getState().startOperation(request, {
      buildLabel,
      originSource: ctx.filePath,
      submissionKey: request.submissionKey,
    });
  } catch (error) {
    failDebugSession({
      projectId: ctx.projectId,
      message: String(error).replace(/^Error:\s*/, ''),
    });
  }
}
