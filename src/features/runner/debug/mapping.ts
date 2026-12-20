/**
 * Mapping between existing runner inputs and serializable debug operation requests.
 *
 * This is intentionally a thin mechanical translation: language discovery,
 * command building and target semantics remain in `languages/` and `exec/`.
 */
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { TestActionContext } from '../exec/context';
import type { RunTarget } from '../runTarget';
import type { JavaJdtlsTarget, LaunchConfig } from '../types';

import type { DebugRequest, DebugTargetRequest } from './operationContracts';

type NativeTargetRequest = Extract<DebugTargetRequest, { kind: 'native' }>;

let requestCounter = 0;

/** Mint a monotonic, session-local opaque request id (never an event name). */
export function mintDebugRequestId(): string {
  requestCounter += 1;
  return `debug-req-${Date.now().toString(36)}-${requestCounter}`;
}

function nativeLanguageOf(target: RunTarget): NativeTargetRequest['language'] {
  // The caller is gated by `capabilitiesFor(lang).debug`; TS has no native debug channel.
  const language = target.kind === 'test' ? target.testCase.lang : target.entry.language;
  return language as NativeTargetRequest['language'];
}

/** Build the wire request for a native Rust/Go debug operation (no resolved program). */
export function nativeRequestOf(
  target: RunTarget,
  ctx: TestActionContext,
  submissionKey: string,
  label: string,
): DebugRequest {
  const base = {
    requestId: mintDebugRequestId(),
    projectId: ctx.projectId,
    worktreePath: ctx.workspace?.worktreePath ?? null,
    originSource: ctx.filePath,
    submissionKey,
    label,
  };
  if (target.kind === 'test') {
    return {
      ...base,
      target: {
        kind: 'native',
        language: nativeLanguageOf(target),
        targetKind: 'test',
        sourceFile: ctx.filePath,
        selector: target.testCase.name,
        variant: target.testCase.variant ?? null,
        enrichment: target.overlay ?? null,
      },
    };
  }
  return {
    ...base,
    target: {
      kind: 'native',
      language: nativeLanguageOf(target),
      targetKind: 'main',
      sourceFile: ctx.filePath,
      selector: '',
      variant: null,
      enrichment: target.overlay ?? null,
    },
  };
}

/** Build the wire request for a launch-config debug operation. */
export function configRequestOf(
  projectId: ProjectId,
  worktreePath: string | null,
  config: LaunchConfig,
  opts: {
    originSource?: string | null;
    currentFile?: string | null;
    submissionKey?: string | null;
  } = {},
): DebugRequest {
  return {
    requestId: mintDebugRequestId(),
    projectId,
    worktreePath,
    target: {
      kind: 'config',
      config,
      currentFile: opts.currentFile ?? null,
    },
    originSource: opts.originSource ?? '',
    submissionKey: opts.submissionKey ?? `${projectId}|config|${config.name}`,
    label: config.name,
  };
}

/** Build the wire request for the Java JDTLS debug operation (no resolved classpath/program). */
export function javaRequestOf(
  projectId: ProjectId,
  worktreePath: string | null,
  target: JavaJdtlsTarget,
  submissionKey: string | null,
): DebugRequest {
  return {
    requestId: mintDebugRequestId(),
    projectId,
    worktreePath,
    target: {
      kind: 'java',
      probeClass: target.probeClass,
      cwd: target.cwd,
      testName: target.testName,
      mainClass: target.mainClass,
      args: target.args,
      launcherJar: target.launcherJar ?? null,
      projectName: target.projectName ?? null,
    },
    originSource: target.originSource ?? '',
    submissionKey: submissionKey ?? `${projectId}|java|${target.cwd}|${target.testName}`,
    label: target.testName,
  };
}
