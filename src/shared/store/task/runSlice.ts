/* eslint-disable import/no-restricted-paths -- taskStore depends on task/lsp feature APIs (inherent dependency) */
import { formatTaskHeader, stopTaskProcess } from '@/features/task/taskRunner';
/* eslint-enable import/no-restricted-paths */
import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { TaskRun } from '@/shared/types/task';
import { workspaceRootOf } from '@/shared/utils/workspaceRef';

import { launchProcessForRun, processHandles, resolveTaskName, runObservers } from './runtime';
import type { RunTaskOptions, TaskSliceCreator, TaskStoreState } from './types';

function rememberRunObservers(runId: string, options?: RunTaskOptions): void {
  if (options?.onOutput || options?.onExit) {
    runObservers.set(runId, { onOutput: options.onOutput, onExit: options.onExit });
  }
}

export const createRunSlice: TaskSliceCreator<Pick<TaskStoreState, 'runTask' | 'stopTask'>> = (
  set,
  get,
) => ({
  runTask: (command: string, configId: string, options?: RunTaskOptions) => {
    const projectState = useProjectStore.getState();
    const activeProject = projectState.activeProject;
    const projectId = options?.workspace?.projectId ?? activeProject?.id;
    if (!projectId) {
      console.error('No active project to run task in');
      return null;
    }

    const project =
      projectState.projects?.find((item) => item.id === projectId) ??
      (activeProject?.id === projectId ? activeProject : undefined);
    if (!project) {
      console.error(`No project found for task workspace: ${projectId}`);
      return null;
    }
    // 运行根由被捕获的 Workspace 身份派生；异步 preflight 期间切换 workspace 不得重定向进程。
    const workspace = options?.workspace ?? activeWorkspaceSession(projectId);
    const projectPath = workspaceRootOf(workspace.key, project.path || '');

    const name = resolveTaskName(get, configId, command, options?.name);
    const sessions = get().consoleSessions;
    const activateRun = (runId: string, consoleSessions?: TaskRun[]): void => {
      set({
        activeConsoleId: runId,
        selectedConfigId: configId,
        ...(consoleSessions ? { consoleSessions } : {}),
      });
      useBottomPanelStore.getState().beginFlow(projectId, 'task-console');
    };

    // Same task already running → focus its console tab (do not spawn a second process)
    const running = sessions.find(
      (s) => s.projectId === projectId && s.configId === configId && s.status === 'running',
    );
    if (running) {
      activateRun(running.id);
      return running.id;
    }

    const runningRun = {
      command,
      name,
      status: 'running' as const,
      processId: null,
      output: formatTaskHeader(command, projectPath),
      exitCode: null,
      startedAt: Date.now(),
      endedAt: null,
      projectPath,
    };

    // Finished run for same config → re-run in-place (clear buffer, new process)
    const finished = sessions.find(
      (s) =>
        s.projectId === projectId &&
        s.configId === configId &&
        (s.status === 'idle' || s.status === 'failed'),
    );
    if (finished) {
      rememberRunObservers(finished.id, options);
      const updated: TaskRun = { ...finished, ...runningRun };
      activateRun(
        finished.id,
        sessions.map((s) => (s.id === finished.id ? updated : s)),
      );
      void launchProcessForRun(set, updated, workspace, options?.cwd);
      return finished.id;
    }

    // New run / new tab
    const id = `task_${crypto.randomUUID()}`;
    rememberRunObservers(id, options);
    const run: TaskRun = { id, projectId, configId, ...runningRun };
    activateRun(id, [...sessions, run]);
    void launchProcessForRun(set, run, workspace, options?.cwd);
    return id;
  },

  stopTask: (runId?: string) => {
    const state = get();
    const id =
      runId ??
      state.activeConsoleId ??
      state.consoleSessions.find(
        (s) => (s.status === 'running' || s.status === 'stopping') && s.source !== 'lsp',
      )?.id;
    if (!id) {
      console.warn('[TaskStore] stopTask: no run');
      return;
    }

    const session = state.consoleSessions.find((s) => s.id === id);
    // LSP log tabs / git output tabs have no task process to stop — ignore.
    if (!session || (session.source ?? 'task') !== 'task') {
      console.warn('[TaskStore] stopTask: not a task run', id);
      return;
    }
    // Idempotent: already stopping — do nothing.
    if (session.status === 'stopping') return;
    if (session.status !== 'running') {
      console.warn('[TaskStore] stopTask: run not running', id);
      return;
    }

    const handle = processHandles.get(id);
    const processId = session.processId ?? handle?.processId ?? null;
    // Do NOT dispose the handle: the terminal-closed listener must stay active
    // to fire finalizeRun (stopping → idle) when the process actually exits.
    processHandles.delete(id);

    if (processId) {
      void stopTaskProcess(processId).catch((e) => console.error('Failed to stop task:', e));
    }

    // Mark stopping: process exit event will finalize to idle via finalizeRun.
    set({
      consoleSessions: state.consoleSessions.map((s) =>
        s.id === id
          ? {
              ...s,
              status: 'stopping' as const,
              processId: null,
              endedAt: Date.now(),
              output: s.output + `\r\n\x1b[90m[Stopping…]\x1b[0m\r\n`,
            }
          : s,
      ),
    });
  },
});
