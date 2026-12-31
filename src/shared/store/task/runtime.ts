/* eslint-disable import/no-restricted-paths -- taskStore depends on task/lsp feature APIs (inherent dependency) */
import {
  formatTaskExit,
  startTaskProcess,
  stopTaskProcess,
  type TaskProcessHandle,
} from '@/features/task/taskRunner';
/* eslint-enable import/no-restricted-paths */
import type { TaskRun } from '@/shared/types/task';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { RunTaskOptions, TaskStoreSet, TaskStoreState } from './types';

/** Per-run observers for programmatic runs, keyed by run id (cleaned up on exit). */
export const runObservers = new Map<string, Pick<RunTaskOptions, 'onOutput' | 'onExit'>>();

/** Active process handles keyed by run id — outside React so hide/show never touches them. */
export const processHandles = new Map<string, TaskProcessHandle>();

export function resolveTaskName(
  get: () => TaskStoreState,
  configId: string,
  command: string,
  explicit?: string,
): string {
  return (
    explicit ??
    get().configs.find((c) => c.id === configId)?.name ??
    get().discovered.find((d) => d.id === configId)?.name ??
    command
  );
}

/** Task 输出字符上限：超过后保留尾部窗口，杜绝无界拼接与巨型 DOM 渲染。 */
const MAX_TASK_OUTPUT_CHARS = 512 * 1024;
/** 截断标记（仅首次截断时注入一次）。 */
const OUTPUT_TRUNCATED_MARK = '\r\n\x1b[33m[output truncated - showing tail]\x1b[0m\r\n';

export function appendOutput(set: TaskStoreSet, runId: string, chunk: string) {
  set((state) => ({
    consoleSessions: state.consoleSessions.map((s) => {
      if (s.id !== runId) return s;
      const next = s.output + chunk;
      if (next.length <= MAX_TASK_OUTPUT_CHARS) {
        return { ...s, output: next };
      }
      // 超限：保留尾部窗口，标记只注入一次
      const alreadyMarked = s.output.startsWith(OUTPUT_TRUNCATED_MARK);
      return {
        ...s,
        output: (alreadyMarked ? '' : OUTPUT_TRUNCATED_MARK) + next.slice(-MAX_TASK_OUTPUT_CHARS),
      };
    }),
  }));
}

export function finalizeRun(set: TaskStoreSet, runId: string, exitCode: number) {
  processHandles.delete(runId);
  set((state) => ({
    consoleSessions: state.consoleSessions.map((s) => {
      if (s.id !== runId) return s;
      // User already requested stop — finalize to idle (stopped is a graceful end).
      if (s.status === 'stopping') {
        return {
          ...s,
          status: 'idle' as const,
          processId: null,
          exitCode: s.exitCode ?? exitCode,
          endedAt: s.endedAt ?? Date.now(),
          output: s.output + `\r\n\x1b[90m[Stopped]\x1b[0m\r\n`,
        };
      }
      // Already finalized by other path — keep buffer, only fill exit metadata.
      if (s.status !== 'running') {
        return {
          ...s,
          processId: null,
          exitCode: s.exitCode ?? exitCode,
          endedAt: s.endedAt ?? Date.now(),
        };
      }
      return {
        ...s,
        status: exitCode === 0 ? ('idle' as const) : ('failed' as const),
        processId: null,
        exitCode,
        endedAt: Date.now(),
        output: s.output + formatTaskExit(exitCode),
      };
    }),
  }));
}

export async function launchProcessForRun(
  set: TaskStoreSet,
  run: TaskRun,
  workspace: WorkspaceSession,
  cwdOverride?: string,
) {
  // Tear down any previous handle for this run id (re-run case)
  const prev = processHandles.get(run.id);
  if (prev) {
    prev.dispose();
    processHandles.delete(run.id);
    if (prev.processId) {
      void stopTaskProcess(prev.processId).catch((err) =>
        reportFrontendError('task.stopProcess', err),
      );
    }
  }

  try {
    const handle = await startTaskProcess({
      command: run.command,
      workspace,
      // 缺省 = 该 session 的运行根（`run.projectPath`，已由 `workspaceRootOf` 派生）；
      // 语言 runner 的模块子目录经 `cwdOverride` 覆盖。
      cwd: cwdOverride ?? run.projectPath,
      onOutput: (chunk) => {
        appendOutput(set, run.id, chunk);
        runObservers.get(run.id)?.onOutput?.(chunk);
      },
      onExit: (code) => {
        finalizeRun(set, run.id, code);
        const observers = runObservers.get(run.id);
        runObservers.delete(run.id);
        observers?.onExit?.(code);
      },
    });
    processHandles.set(run.id, handle);
    set((state) => ({
      consoleSessions: state.consoleSessions.map((s) =>
        s.id === run.id ? { ...s, processId: handle.processId } : s,
      ),
    }));
  } catch (e) {
    console.error('[TaskStore] failed to start task process:', e);
    const observers = runObservers.get(run.id);
    runObservers.delete(run.id);
    observers?.onExit?.(1);
    const msg = `\x1b[31m[Failed to start task: ${String(e)}]\x1b[0m\r\n`;
    set((state) => ({
      consoleSessions: state.consoleSessions.map((s) =>
        s.id === run.id
          ? {
              ...s,
              status: 'failed' as const,
              processId: null,
              exitCode: 1,
              endedAt: Date.now(),
              output: s.output + msg,
            }
          : s,
      ),
    }));
  }
}
