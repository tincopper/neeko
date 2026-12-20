/**
 * Wire contracts for the backend debug operation API (`debug_start` /
 * `debug_retry` / `debug_cancel` / `debug_list_attempts`).
 *
 * These mirror `src-tauri/src/dap/attempts` serde shapes exactly (camelCase
 * fields, internally tagged `kind` unions).
 */
import type { DebugRunLanguage } from './contracts';

export type DebugTargetKind = 'test' | 'main';

export type DebugTargetRequest =
  | {
      kind: 'native';
      language: Exclude<DebugRunLanguage, 'ts'>;
      targetKind: DebugTargetKind;
      sourceFile: string;
      selector: string;
      enrichment?: unknown;
    }
  | {
      kind: 'java';
      targetKind: DebugTargetKind;
      sourceFile: string;
      probeClass: string;
      mainClass: string;
      selectors?: string[];
      launcherJar?: string | null;
      projectName?: string | null;
    };

/** Matches Rust `dap::attempts::DebugRequest` (no resolved `program`). */
export interface AcceptedAttempt {
  attemptId: string;
  requestId: string;
  projectId: string;
  seq: number;
}

export interface DebugRequest {
  requestId: string;
  projectId: string;
  worktreePath: string | null;
  target: DebugTargetRequest;
  originSource: string;
  submissionKey: string;
  label: string;
}

export type DebugAttemptState =
  | 'requested'
  | 'preparing'
  | 'building'
  | 'artifactReady'
  | 'starting'
  | 'running'
  | 'stopped'
  | 'terminated'
  | 'failed'
  | 'cancelled';

export interface DebugArtifactDto {
  program: string;
  fingerprint: string;
  producedAtMs: number;
  adapter: string;
}

export interface DebugAttemptDto {
  attemptId: string;
  requestId: string;
  projectId: string;
  seq: number;
  cause: 'initial' | 'retry' | 'reattach';
  state: DebugAttemptState;
  artifact: DebugArtifactDto | null;
  sessionId: string | null;
  error: {
    code: string;
    message: string;
    stdoutTail?: string | null;
    stderrTail?: string | null;
    remediation?: unknown;
  } | null;
}

/** Mirrors Rust `DebugAttemptEventKind` serde values. */
export const DEBUG_ATTEMPT_EVENT_KINDS = ['started', 'retried', 'cancelled', 'updated'] as const;

export type DebugAttemptEventKind = (typeof DEBUG_ATTEMPT_EVENT_KINDS)[number];

export interface DebugAttemptEvent {
  kind: DebugAttemptEventKind;
  attempt: DebugAttemptDto;
}
