/* eslint-disable import/no-restricted-paths -- taskStore depends on task/lsp feature APIs (inherent dependency) */
import { lspGetServerLogs } from '@/features/lsp/api/lspApi';
import { stopTaskProcess } from '@/features/task/taskRunner';
/* eslint-enable import/no-restricted-paths */
import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import type { TaskRun } from '@/shared/types/task';
import { reportFrontendError } from '@/shared/utils/errorReporting';

import { formatLspLogs, lspConsoleSessionId } from './console';
import { processHandles, runObservers } from './runtime';
import type { TaskSliceCreator, TaskStoreState } from './types';

export const createConsoleSlice: TaskSliceCreator<
  Pick<
    TaskStoreState,
    | 'setSelectedConfig'
    | 'setActiveConsoleId'
    | 'closeConsoleSession'
    | 'openLspLogConsole'
    | 'refreshLspLogConsole'
  >
> = (set, get) => ({
  setSelectedConfig: (id) => set({ selectedConfigId: id }),

  setActiveConsoleId: (id) => set({ activeConsoleId: id }),

  closeConsoleSession: (id) => {
    const session = get().consoleSessions.find((s) => s.id === id);
    // LSP tabs: drop buffer only — never stop the language server process.
    if (session?.source !== 'lsp') {
      const handle = processHandles.get(id);
      handle?.dispose();
      processHandles.delete(id);
      const processId = session?.processId ?? handle?.processId ?? null;
      if (processId) {
        void stopTaskProcess(processId).catch((err) =>
          reportFrontendError('task.stopProcess', err),
        );
      }
      // dispose() detaches the exit listener, so an observed run would never
      // report exit — end it here (process killed → non-zero) to release the
      // runObservers entry instead of leaking it.
      const observers = runObservers.get(id);
      runObservers.delete(id);
      observers?.onExit?.(1);
    }
    set((state) => {
      const next = state.consoleSessions.filter((s) => s.id !== id);
      let active = state.activeConsoleId;
      if (active === id) {
        active = next.length > 0 ? next[next.length - 1].id : null;
      }
      return {
        consoleSessions: next,
        activeConsoleId: active,
      };
    });
    // 该**项目**已无会话 ⇒ 收起面板（旧实现数的是全局会话数，别的项目的会话会让
    // 空面板留着）。仍有会话时保持展开 —— 这是用户的关闭动作，不是状态同步。
    if (session && !get().consoleSessions.some((s) => s.projectId === session.projectId)) {
      useBottomPanelStore.getState().closePanel(session.projectId, 'task-console');
    }
  },

  openLspLogConsole: async ({ projectId, projectPath, languageId, serverName }) => {
    const id = lspConsoleSessionId(projectPath, languageId);
    const sessions = get().consoleSessions;
    const existing = sessions.find((s) => s.id === id);

    if (existing) {
      set({ activeConsoleId: id });
    } else {
      const run: TaskRun = {
        id,
        projectId,
        projectPath,
        configId: `lsp:${languageId}`,
        name: serverName,
        command: `lsp logs · ${serverName}`,
        status: 'running',
        processId: null,
        output: `\x1b[90m[LSP logs · ${serverName}]\x1b[0m\r\n\x1b[90mLoading…\x1b[0m\r\n`,
        exitCode: null,
        startedAt: Date.now(),
        endedAt: null,
        source: 'lsp',
        languageId,
      };
      set({
        activeConsoleId: id,
        consoleSessions: [...sessions, run],
      });
    }
    useBottomPanelStore.getState().beginFlow(projectId, 'task-console');

    try {
      const entries = await lspGetServerLogs(projectPath, languageId, 500);
      const output = formatLspLogs(serverName, entries);
      set((state) => ({
        consoleSessions: state.consoleSessions.map((s) =>
          s.id === id
            ? {
                ...s,
                name: serverName,
                status: 'running' as const,
                output,
              }
            : s,
        ),
      }));
    } catch (e) {
      console.error('[TaskStore] openLspLogConsole failed:', e);
      const msg = `\x1b[31m[Failed to load LSP logs: ${String(e)}]\x1b[0m\r\n`;
      set((state) => ({
        consoleSessions: state.consoleSessions.map((s) =>
          s.id === id
            ? {
                ...s,
                status: 'failed' as const,
                output: (s.output || '') + msg,
              }
            : s,
        ),
      }));
    }
  },

  refreshLspLogConsole: async (sessionId: string) => {
    const session = get().consoleSessions.find((s) => s.id === sessionId);
    if (!session || session.source !== 'lsp' || !session.languageId) return;
    try {
      const entries = await lspGetServerLogs(session.projectPath, session.languageId, 500);
      const output = formatLspLogs(session.name, entries);
      set((state) => ({
        consoleSessions: state.consoleSessions.map((s) =>
          s.id === sessionId ? { ...s, status: 'running' as const, output } : s,
        ),
      }));
    } catch (e) {
      console.warn('[TaskStore] refreshLspLogConsole failed:', e);
    }
  },
});
