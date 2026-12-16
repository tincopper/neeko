import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { ConsoleLine } from '../../types';

import { selectedSessionIdForProject } from './sessionSelectors';
import { nextConsoleSeq } from './shared';
import type { DebugConsoleSlice, DebugSliceCreator } from './types';

export const MAX_CONSOLE_LINES_PER_SESSION = 200;
export const MAX_PROJECT_DIAGNOSTICS = 200;

function appendLine(lines: readonly ConsoleLine[], next: ConsoleLine, max: number): ConsoleLine[] {
  const last = lines.at(-1);
  if (next.kind === 'sys' && last?.kind === 'sys' && last.text === next.text) return [...lines];
  return [...lines, next].slice(-max);
}

function createLine(kind: ConsoleLine['kind'], text: string, projectId: ProjectId): ConsoleLine {
  return { id: nextConsoleSeq(), kind, text, projectId };
}

export const createConsoleSlice: DebugSliceCreator<DebugConsoleSlice> = (set, get) => ({
  projectDiagnostics: {},
  projectErrors: {},
  pendingLaunchLinesByProject: {},
  buildProgressByProject: {},

  beginLaunch: (projectId) =>
    set({
      pendingLaunchLinesByProject: { ...get().pendingLaunchLinesByProject, [projectId]: [] },
      projectDiagnostics: { ...get().projectDiagnostics, [projectId]: [] },
    }),

  beginBuild: (projectId, label) =>
    set({
      buildProgressByProject: {
        ...get().buildProgressByProject,
        [projectId]: { label, startedAt: Date.now() },
      },
    }),

  endBuild: (projectId) => {
    const buildProgressByProject = { ...get().buildProgressByProject };
    delete buildProgressByProject[projectId];
    set({ buildProgressByProject });
  },

  clearConsole: (projectId, sessionId) => {
    const state = get();
    const targetSessionId =
      sessionId === undefined ? selectedSessionIdForProject(state, projectId) : sessionId;
    const pending = { ...state.pendingLaunchLinesByProject };
    delete pending[projectId];
    const diagnostics = { ...state.projectDiagnostics };
    delete diagnostics[projectId];
    const sessionsById = { ...state.sessionsById };
    if (targetSessionId && sessionsById[targetSessionId]) {
      sessionsById[targetSessionId] = {
        ...sessionsById[targetSessionId],
        consoleLines: [],
      };
    }
    set({
      projectDiagnostics: diagnostics,
      pendingLaunchLinesByProject: pending,
      sessionsById,
    });
  },

  pushLaunchConsole: (projectId, kind, text) =>
    set((state) => {
      const next = createLine(kind, text, projectId);
      const lines = appendLine(
        state.pendingLaunchLinesByProject[projectId] ?? [],
        next,
        MAX_PROJECT_DIAGNOSTICS,
      );
      return {
        pendingLaunchLinesByProject: { ...state.pendingLaunchLinesByProject, [projectId]: lines },
        projectDiagnostics: { ...state.projectDiagnostics, [projectId]: lines },
      };
    }),

  completeLaunch: (projectId, sessionId) =>
    set((state) => {
      const lines = state.pendingLaunchLinesByProject[projectId] ?? [];
      const record = state.sessionsById[sessionId];
      if (!record) return state;
      const pending = { ...state.pendingLaunchLinesByProject };
      const diagnostics = { ...state.projectDiagnostics };
      const projectErrors = { ...state.projectErrors };
      delete pending[projectId];
      delete diagnostics[projectId];
      delete projectErrors[projectId];
      return {
        pendingLaunchLinesByProject: pending,
        projectDiagnostics: diagnostics,
        projectErrors,
        sessionsById: {
          ...state.sessionsById,
          [sessionId]: {
            ...record,
            consoleLines: [...record.consoleLines, ...lines].slice(-MAX_CONSOLE_LINES_PER_SESSION),
          },
        },
      };
    }),

  failLaunch: (projectId) => {
    // 失败后诊断仍留在 projectDiagnostics（供面板横幅与证据展示）；
    // 只丢弃 pending 缓冲，避免下一次启动把它当成新会话的输入。
    const pending = { ...get().pendingLaunchLinesByProject };
    delete pending[projectId];
    set({ pendingLaunchLinesByProject: pending });
  },

  pushSessionConsole: (sessionId, kind, text) =>
    set((state) => {
      const record = state.sessionsById[sessionId];
      if (!record) return state;
      const next = createLine(kind, text, record.info.projectId);
      return {
        sessionsById: {
          ...state.sessionsById,
          [sessionId]: {
            ...record,
            consoleLines: appendLine(record.consoleLines, next, MAX_CONSOLE_LINES_PER_SESSION),
          },
        },
      };
    }),

  // 无 session ID 的启动前输出**必须显式带项目**：此前靠一个全局可变
  // `pendingConsoleProjectId` 反查归属，两个项目并发启动时后者的 claim 会让前者的
  // 后续行盖到后者的 bucket 上（用户看到别人的构建错误）。
  pushConsoleFor: (projectId, kind, text) => get().pushLaunchConsole(projectId, kind, text),
});
