/**
 * Mapping between existing runner inputs and serializable Debug recipe data.
 *
 * This is intentionally a thin mechanical translation: language discovery,
 * command building and target semantics remain in `languages/` and `exec/`.
 */
import type { TestActionContext } from '../exec/context';
import type { RunTarget } from '../runTarget';
import type { MainEntry, TestCaseInfo } from '../syntax/contract';

import type { DebugRunRequest, DebugRunTargetRef } from './contracts';

let requestCounter = 0;

/** Mint a monotonic, session-local opaque request id (never an event name). */
export function mintDebugRequestId(): string {
  requestCounter += 1;
  return `debug-req-${Date.now().toString(36)}-${requestCounter}`;
}

/** Convert a `RunTarget` into a plain serializable target reference. */
export function targetRefOf(target: RunTarget): DebugRunTargetRef {
  if (target.kind === 'test') {
    return {
      kind: 'test',
      language: target.testCase.lang,
      name: target.testCase.name,
      line: target.testCase.line,
      enrichment: target.overlay ?? null,
    };
  }
  return {
    kind: 'main',
    language: target.entry.language,
    line: target.entry.line,
    enrichment: target.overlay ?? null,
  };
}

/** Convert a serialized target reference back into a `RunTarget` (inverse of `targetRefOf`). */
export function targetOfRef(ref: DebugRunTargetRef): RunTarget {
  if (ref.kind === 'test') {
    const testCase: TestCaseInfo = { name: ref.name, line: ref.line, lang: ref.language };
    return { kind: 'test', testCase, overlay: ref.enrichment };
  }
  const entry: MainEntry = { line: ref.line, language: ref.language };
  return { kind: 'main', entry, overlay: ref.enrichment };
}

/** Build a request from an existing action context/target (no behavior change). */
export function requestOf(
  target: RunTarget,
  ctx: TestActionContext,
  submissionKey: string,
  label: string,
): DebugRunRequest {
  return {
    requestId: mintDebugRequestId(),
    projectId: ctx.projectId,
    worktreePath: ctx.workspace?.worktreePath ?? null,
    projectPath: ctx.projectPath,
    filePath: ctx.filePath,
    submissionKey,
    label,
    target: targetRefOf(target),
  };
}
