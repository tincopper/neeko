import { useTaskStore } from '@/shared/store/taskStore';

import { dapControl, dapStopSession } from '../../api/debugApi';
import { configRequestOf } from '../../debug/mapping';
import { activeWorkspaceRoot } from '../../exec/context';
import { mainSessionLabel } from '../../languages/sessionName';

import { reportOperationFailure } from './operationFailure';
import {
  hydrateDebugAttempts,
  retryDebugOperation,
  startDebugOperation,
  startJavaOperation,
} from './operationLaunch';
import { applyAttemptProjection } from './operationProjection';
import { activeTargetId, createSessionLaunch, targetId } from './sessionLaunch';
import { resetSessionRecord } from './sessionRecord';
import { isProjectLaunchBusy, selectedSessionIdForProject } from './sessionSelectors';
import {
  endedSessionRecord,
  isLiveSession,
  isTerminalSessionStatus,
  notifyError,
  patchSessionRecord,
  withSessionRecord,
} from './shared';
import type { DebugSessionSlice, DebugSliceCreator } from './types';

export const createSessionSlice: DebugSliceCreator<DebugSessionSlice> = (set, get, api) => {
  const { registerSession, selectSession } = createSessionLaunch((patch) => set(patch), get);
  return {
    sessionsById: {},
    selectedSessionIdByProject: {},
    launchingProjects: {},
    attemptsById: {},
    latestAttemptByRequest: {},
    attemptOrderByRequest: {},
    pendingAttemptByRequest: {},
    pendingOperationsByRequest: {},
    setAttemptSnapshot: (attempt) =>
      set({ attemptsById: { ...get().attemptsById, [attempt.attemptId]: attempt } }),
    bindAcceptedAttempt: (requestId, attemptId) =>
      set({
        pendingAttemptByRequest: { ...get().pendingAttemptByRequest, [requestId]: attemptId },
      }),
    registerPendingOperation: (operation) =>
      set({
        pendingOperationsByRequest: {
          ...get().pendingOperationsByRequest,
          [operation.requestId]: operation,
        },
      }),
    setPendingOperationAttempt: (requestId, attemptId) => {
      const current = get().pendingOperationsByRequest[requestId];
      if (!current) return;
      set({
        pendingAttemptByRequest: {
          ...get().pendingAttemptByRequest,
          [requestId]: attemptId,
        },
        pendingOperationsByRequest: {
          ...get().pendingOperationsByRequest,
          [requestId]: { ...current, attemptId },
        },
      });
    },
    updatePendingOperation: (requestId, patch) => {
      const current = get().pendingOperationsByRequest[requestId];
      if (!current) return;
      set({
        pendingOperationsByRequest: {
          ...get().pendingOperationsByRequest,
          [requestId]: { ...current, ...patch },
        },
      });
    },
    clearPendingOperation: (requestId) => {
      if (!get().pendingOperationsByRequest[requestId]) return;
      const pendingOperationsByRequest = { ...get().pendingOperationsByRequest };
      delete pendingOperationsByRequest[requestId];
      set({ pendingOperationsByRequest });
    },
    applyAttemptEvent: (attempt, source) =>
      applyAttemptProjection(get, (patch) => set(patch), attempt, source),
    hydrateAttempts: (projectId) => hydrateDebugAttempts(get, (patch) => set(patch), projectId),
    earlyTerminalSessionIds: {},
    markSessionTerminatedEarly: (sessionId) => {
      if (!sessionId || get().earlyTerminalSessionIds[sessionId]) return;
      set({
        earlyTerminalSessionIds: { ...get().earlyTerminalSessionIds, [sessionId]: true },
      });
    },
    selectSession,
    registerSession,
    sessionForId: (sessionId) => get().sessionsById[sessionId] ?? null,
    lastLaunchFor: (sessionId) => get().sessionsById[sessionId]?.lastLaunch ?? null,
    setLaunchingFor: (projectId, value) =>
      set({
        launchingProjects: { ...get().launchingProjects, [projectId]: value },
      }),
    setLastLaunch: (intent, sessionId) => {
      const id =
        sessionId ?? (intent ? selectedSessionIdForProject(get(), intent.projectId) : null);
      if (id && get().sessionsById[id]) set(patchSessionRecord(get(), id, { lastLaunch: intent }));
    },
    startOperation: (request, opts) => startDebugOperation(get, api, request, opts),
    startJavaOperation: (request, opts) => startJavaOperation(get, api, request, opts),
    rerun: async (projectId, sessionId) => {
      const id = targetId(get(), projectId, sessionId);
      if (!id) return;
      const intent = get().sessionsById[id]?.lastLaunch;
      if (!intent || intent.projectId !== projectId || isProjectLaunchBusy(get(), projectId))
        return;
      try {
        await retryDebugOperation(get, api, projectId, id);
      } catch (error) {
        reportOperationFailure(get, projectId, String(error).replace(/^Error:\s*/, ''));
      }
    },
    resetSession: (sessionId) => {
      const id = activeTargetId(get(), sessionId);
      const record = id ? get().sessionsById[id] : null;
      if (!id || !record) return;
      set(withSessionRecord(get(), resetSessionRecord(record)));
    },
    start: async (projectId, currentFile, capturedWorkspace) => {
      if (isProjectLaunchBusy(get(), projectId)) return;
      const workspaceRoot = capturedWorkspace?.worktreePath ?? activeWorkspaceRoot(projectId);
      try {
        const name = get().selectedConfigName;
        let config = get().configs.find((entry) => entry.name === name);
        if (!config) {
          await get().loadConfigs(projectId);
          config = get().configs.find((entry) => entry.name === get().selectedConfigName);
        }
        if (!config) throw new Error('No launch configuration or entry point found.');
        const request = configRequestOf(projectId, workspaceRoot, config, {
          originSource: currentFile ?? null,
          currentFile: currentFile ?? null,
        });
        await get().startOperation(request, {
          originSource: currentFile ?? null,
          submissionKey: request.submissionKey,
        });
      } catch (error) {
        const message = String(error).replace(/^Error:\s*/, '');
        reportOperationFailure(get, projectId, message);
        throw error;
      }
    },
    startWithConfig: async (projectId, config, opts) => {
      if (isProjectLaunchBusy(get(), projectId)) return null;
      const workspaceRoot = activeWorkspaceRoot(projectId);
      const request = configRequestOf(projectId, workspaceRoot, config, {
        originSource: opts?.originSource ?? null,
        currentFile: opts?.currentFile ?? null,
        submissionKey: opts?.submissionKey ?? null,
      });
      try {
        return await get().startOperation(request, {
          originSource: opts?.originSource ?? null,
          submissionKey: opts?.submissionKey ?? request.submissionKey,
          reset: opts?.reset,
        });
      } catch (error) {
        reportOperationFailure(get, projectId, String(error).replace(/^Error:\s*/, ''));
        return null;
      }
    },
    deleteSession: (sessionId) => {
      const record = get().sessionsById[sessionId];
      if (!record || !isTerminalSessionStatus(record.info.status)) return;
      const sessionsById = { ...get().sessionsById };
      delete sessionsById[sessionId];
      const selectedSessionIdByProject = { ...get().selectedSessionIdByProject };
      const { projectId } = record.info;
      if (selectedSessionIdByProject[projectId] === sessionId) {
        selectedSessionIdByProject[projectId] = null;
      }
      set({ sessionsById, selectedSessionIdByProject });
    },
    attachSession: (info, originSource, submissionKey, operation) => {
      registerSession(info, true, originSource, 'beginFlow', submissionKey, operation ?? null);
      if (info.status === 'stopped' || info.status === 'starting')
        void get().refreshStackAndVars(info.sessionId);
    },
    setPanelError: (projectId, message) => {
      if (!projectId) return;
      const projectErrors = { ...get().projectErrors };
      if (message) projectErrors[projectId] = message;
      else delete projectErrors[projectId];
      set({ projectErrors });
      if (message) get().beginFlow(projectId, 'console');
    },
    stopSilent: async (projectId) => {
      const records = Object.values(get().sessionsById).filter(
        (record) =>
          (!projectId || record.info.projectId === projectId) && isLiveSession(record.info),
      );
      await Promise.all(
        records.map(async (record) => {
          try {
            await dapStopSession(record.info.sessionId);
          } catch (error) {
            get().pushSessionConsole(record.info.sessionId, 'err', String(error));
          }
          const current = get().sessionsById[record.info.sessionId];
          if (current) {
            set(withSessionRecord(get(), endedSessionRecord(current, current, 'Stopped')));
          }
        }),
      );
    },
    debugEntry: async (projectId, entry, currentFile, capturedWorkspace) => {
      if (!get().configs.some((config) => config.name === entry.configName)) {
        await get().addConfig(projectId, {
          name: entry.configName,
          type: entry.adapterType,
          request: 'launch',
          program: entry.programTemplate,
          cwd: '${workspaceFolder}',
          args: [],
          mode: entry.mode ?? null,
          preLaunchTask: entry.preLaunchTask ?? null,
          stopOnEntry: false,
        });
      } else set({ selectedConfigName: entry.configName });
      await get().start(projectId, currentFile, capturedWorkspace);
    },
    runEntry: (projectId, entry) => {
      get().pushConsoleFor(projectId, 'sys', `Run: ${entry.runCommand}`);
      // 会话名与 Debug 同形；缺了它 Task Console 会回退成整行 shell 命令。
      useTaskStore.getState().runTask(entry.runCommand, `entry-run:${entry.id}`, {
        name: mainSessionLabel('Run', entry.name),
      });
    },
    stop: async (sessionId) => {
      // 缺参 = title bar 的 Stop：目标是**当前激活项目**的选中 session（唯一解析点）。
      const id = activeTargetId(get(), sessionId);
      if (!id) return;
      try {
        await dapStopSession(id);
      } catch (error) {
        get().pushSessionConsole(id, 'err', String(error));
      }
      const current = get().sessionsById[id];
      if (current) {
        set(withSessionRecord(get(), endedSessionRecord(current, current, 'Stopped')));
      }
    },
    control: async (action, sessionId) => {
      // 同上：不得回退到「任意项目的第一个选择」（那会把控制发给别的项目的会话）。
      const id = activeTargetId(get(), sessionId);
      const record = id ? get().sessionsById[id] : null;
      if (!id || !record || !isLiveSession(record.info)) return;
      try {
        await dapControl(id, action);
      } catch (error) {
        const message = String(error);
        set(patchSessionRecord(get(), id, { error: message }));
        get().pushSessionConsole(id, 'err', message);
        notifyError(message);
      }
    },
    clearError: (sessionId) => {
      const id = activeTargetId(get(), sessionId);
      if (id) set(patchSessionRecord(get(), id, { error: null }));
    },
  };
};
