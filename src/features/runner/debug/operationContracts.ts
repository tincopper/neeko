/**
 * Wire contracts for the backend debug operation API (`debug_start` /
 * `debug_retry` / `debug_cancel` / `debug_list_attempts`).
 *
 * These mirror `src-tauri/src/dap/attempts` serde shapes exactly (camelCase
 * fields, internally tagged `kind` unions).
 */
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { JavaDebugStartResult, LaunchConfig } from '../types';

import type { DebugRunLanguage } from './contracts';

export type DebugTargetKind = 'test' | 'main';

export type DebugTargetRequest =
  | {
      kind: 'native';
      language: Exclude<DebugRunLanguage, 'ts' | 'java'>;
      targetKind: DebugTargetKind;
      sourceFile: string;
      selector: string;
      variant?: string | null;
      enrichment?: unknown;
    }
  | {
      kind: 'java';
      probeClass: string;
      cwd: string;
      testName: string;
      mainClass: string;
      args?: string[];
      launcherJar?: string | null;
      projectName?: string | null;
    }
  | {
      kind: 'config';
      config: LaunchConfig;
      currentFile?: string | null;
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
  projectId: ProjectId;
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
  projectId: ProjectId;
  seq: number;
  revision: number;
  operationKind?: 'native-test' | 'native-main' | 'config' | 'jdtls' | null;
  label?: string | null;
  originSource?: string | null;
  submissionKey?: string | null;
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

/** Mirrors Rust `JavaDebugStartResponse`: JDTLS three-state outcome + attempt snapshot. */
export interface JavaDebugStartResponse {
  outcome: JavaDebugStartResult;
  attempt: DebugAttemptDto;
}
