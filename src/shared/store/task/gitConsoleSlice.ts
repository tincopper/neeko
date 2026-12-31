/* eslint-disable import/no-restricted-paths -- taskStore depends on task/lsp feature APIs (inherent dependency) */
import { cancelGitSync } from '@/features/git/api/gitApi';
/* eslint-enable import/no-restricted-paths */
import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import type { TaskRun } from '@/shared/types/task';

import { gitConsoleSessionId, repoDisplayName } from './console';
import { appendOutput, finalizeRun } from './runtime';
import type { TaskSliceCreator, TaskStoreState } from './types';

export const createGitConsoleSlice: TaskSliceCreator<
  Pick<
    TaskStoreState,
    | 'openGitConsole'
    | 'appendGitConsoleOutput'
    | 'finishGitConsole'
    | 'failGitConsole'
    | 'awaitAuthGitConsole'
    | 'cancelGitConsole'
  >
> = (set, get) => ({
  openGitConsole: ({ projectId, projectPath, header }) => {
    const id = gitConsoleSessionId(projectPath);
    const sessions = get().consoleSessions;
    const existing = sessions.find((s) => s.id === id);
    const headerLine = `\x1b[36m$ ${header}\x1b[0m\r\n`;

    if (existing) {
      set((state) => ({
        consoleSessions: state.consoleSessions.map((s) =>
          s.id === id
            ? {
                ...s,
                status: 'running' as const,
                processId: null,
                endedAt: null,
                output: (s.output ? `${s.output}\r\n` : '') + headerLine,
              }
            : s,
        ),
        activeConsoleId: id,
      }));
    } else {
      const run: TaskRun = {
        id,
        projectId,
        projectPath,
        configId: id,
        name: `Git · ${repoDisplayName(projectPath)}`,
        command: header,
        status: 'running',
        processId: null,
        output: headerLine,
        exitCode: null,
        startedAt: Date.now(),
        endedAt: null,
        source: 'git',
      };
      set({
        activeConsoleId: id,
        consoleSessions: [...sessions, run],
      });
    }
    useBottomPanelStore.getState().beginFlow(projectId, 'task-console');
    return id;
  },

  appendGitConsoleOutput: (runId, chunk) => {
    appendOutput(set, runId, chunk);
  },

  finishGitConsole: (runId, ok) => {
    finalizeRun(set, runId, ok ? 0 : 1);
  },

  failGitConsole: (runId, error) => {
    const run = get().consoleSessions.find((s) => s.id === runId);
    if (run?.status === 'stopping') {
      // 用户已请求取消：按 [Stopped] 优雅收尾，不计失败。
      finalizeRun(set, runId, 1);
      return true;
    }
    appendOutput(set, runId, `\x1b[31m${String(error)}\x1b[0m\r\n`);
    finalizeRun(set, runId, 1);
    return false;
  },

  awaitAuthGitConsole: (runId) => {
    appendOutput(set, runId, '\x1b[33m[authentication required]\x1b[0m\r\n');
    finalizeRun(set, runId, 0);
  },

  cancelGitConsole: async (runId) => {
    set((state) => ({
      consoleSessions: state.consoleSessions.map((s) =>
        s.id === runId && s.status === 'running' ? { ...s, status: 'stopping' as const } : s,
      ),
    }));
    try {
      await cancelGitSync(runId);
    } catch (e) {
      console.warn('[TaskStore] cancelGitConsole failed:', e);
    }
  },
});
