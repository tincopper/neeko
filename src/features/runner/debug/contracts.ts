/**
 * Serializable recipe data for Debug rerun.
 *
 * A recipe is data-only: no functions, no store references, no captured
 * closures. Language discovery and command building stay in `languages/`;
 * `replay.ts` dispatches to the owning language chain so resolved artifacts
 * are always rebuilt.
 */
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { JavaJdtlsTarget, LaunchConfig } from '../types';

export type DebugRunLanguage = 'rust' | 'go' | 'java' | 'ts';

/** A serializable identity for a runnable target (no closures, no class instances). */
export type DebugRunTargetRef =
  | {
      kind: 'test';
      language: DebugRunLanguage;
      name: string;
      line: number;
      /** Language-private enrichment, carried opaquely; decoded only in `languages/<lang>/`. */
      enrichment: unknown;
    }
  | {
      kind: 'main';
      language: DebugRunLanguage;
      line: number;
      enrichment: unknown;
    };

/**
 * User intent for one debug pipeline.
 *
 * `requestId` is minted by the caller; `submissionKey` is the existing dedup
 * identity from `exec/launch` (same target/context ⇒ same key).
 */
export interface DebugRunRequest {
  requestId: string;
  projectId: ProjectId;
  /** Execution-unit root captured at request time; backend resolves it authoritatively. */
  worktreePath: string | null;
  projectPath: string | null;
  filePath: string;
  submissionKey: string;
  label: string;
  target: DebugRunTargetRef;
}

/**
 * Data-oriented reproduction of a debug pipeline.
 *
 * - `native`: keeps only the semantic request; replay re-runs the language
 *   `planDebug` chain (build → parse artifact → DAP launch). No resolved
 *   `program` is ever stored in the recipe.
 * - `java`: replays the JDTLS chain with the target assembled by the Java
 *   language module.
 * - `config`: replays a snapshotted launch configuration.
 */
export type DebugRunRecipe =
  | {
      kind: 'native';
      request: DebugRunRequest;
    }
  | {
      kind: 'java';
      projectId: ProjectId;
      target: JavaJdtlsTarget;
      submissionKey: string | null;
    }
  | {
      kind: 'config';
      projectId: ProjectId;
      config: LaunchConfig;
      originSource: string | null;
    };
