import { useTaskStore } from '@/shared/store/taskStore';

import {
  dapControl,
  debugListAttempts,
  dapStartSession,
  dapStartSessionConfig,
  dapStopSession,
  debugRetry,
} from '../../api/debugApi';
import type { DebugAttemptDto } from '../../debug/operationContracts';
import { replayDebugRecipe } from '../../debug/replay';
import { activeWorkspaceRoot } from '../../exec/context';
import { mainSessionLabel } from '../../languages/sessionName';

import { activeTargetId, createSessionLaunch, targetId } from './sessionLaunch';
import { resetSessionRecord } from './sessionRecord';
import {
  hasLiveSessionForConfig,
  hasLiveSubmission,
  isProjectLaunchBusy,
  selectedSessionIdForProject,
  waitForNoLiveSubmission,
} from './sessionSelectors';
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
  const { registerSession, selectSession, launchSession, setIntent } = createSessionLaunch(
    (patch) => set(patch),
    get,
  );
  return {
    sessionsById: {},
    selectedSessionIdByProject: {},
    launchingProjects: {},
    attemptsById: {},
    pendingAttemptByRequest: {},
    setAttemptSnapshot: (attempt) =>
      set({ attemptsById: { ...get().attemptsById, [attempt.attemptId]: attempt } }),
    bindAcceptedAttempt: (requestId, attemptId) =>
      set({
        pendingAttemptByRequest: { ...get().pendingAttemptByRequest, [requestId]: attemptId },
      }),
    hydrateAttempts: async (projectId) => {
      try {
        const attempts = await debugListAttempts(projectId);
        set((state) => ({
          attemptsById: attempts.reduce<Record<string, DebugAttemptDto>>(
            (next, attempt) => ({ ...next, [attempt.attemptId]: attempt }),
            state.attemptsById,
          ),
        }));
        for (const attempt of attempts) {
          if (!attempt.sessionId || !get().sessionsById[attempt.sessionId]) continue;
          set(
            patchSessionRecord(get(), attempt.sessionId, {
              requestId: attempt.requestId,
              attemptId: attempt.attemptId,
            }),
          );
        }
      } catch (error) {
        get().pushLaunchConsole(
          projectId,
          'err',
          `Failed to hydrate debug attempts: ${String(error)}`,
        );
      }
    },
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
    rerun: async (projectId, sessionId) => {
      const id = targetId(get(), projectId, sessionId);
      if (!id) return;
      const intent = get().sessionsById[id]?.lastLaunch;
      if (!intent || intent.projectId !== projectId || isProjectLaunchBusy(get(), projectId))
        return;
      const previous = get().sessionsById[id];
      if (previous && !isTerminalSessionStatus(previous.info.status)) await get().stop(id);
      if (previous?.requestId) {
        await debugRetry(previous.requestId);
      } else {
        await replayDebugRecipe(intent.recipe);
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
      let prepared = false;
      try {
        const name = get().selectedConfigName;
        let config = get().configs.find((entry) => entry.name === name);
        if (!config) {
          await get().loadConfigs(projectId);
          config = get().configs.find((entry) => entry.name === get().selectedConfigName);
        }
        if (!config) throw new Error('No launch configuration or entry point found.');
        // 同 configName 已有 live 会话 → 排队等它结束再启动（不覆盖、不丢弃本次提交）。
        // 未被阻塞时不进 await：保持 beginLaunch 同步直达。
        if (hasLiveSessionForConfig(get(), projectId, config.name)) {
          await waitForNoLiveSubmission(api, projectId, { configName: config.name });
          // 等待期间别的入口可能已起启动链：busy 则放弃本次（不并发启动）。
          if (isProjectLaunchBusy(get(), projectId)) return;
        }
        get().beginLaunch(projectId);
        prepared = true;
        get().setLaunchingFor(projectId, true);
        try {
          const info = await launchSession(projectId, config, () =>
            dapStartSession(projectId, workspaceRoot, config!.name, currentFile),
          );
          setIntent(info.sessionId, config);
        } finally {
          get().setLaunchingFor(projectId, false);
        }
      } catch (error) {
        if (!prepared) get().beginLaunch(projectId);
        const message = String(error).replace(/^Error:\s*/, '');
        get().pushLaunchConsole(projectId, 'err', message);
        get().failLaunch(projectId);
        set({ projectErrors: { ...get().projectErrors, [projectId]: message } });
        get().beginFlow(projectId, 'console');
        throw error;
      }
    },
    startWithConfig: async (projectId, config, opts) => {
      if (isProjectLaunchBusy(get(), projectId)) return null;
      // 重复提交排队（启动前、任何状态变更之前）：同 configName 或同提交目标已有 live
      // 会话 → 等它进入终态再继续本次启动，不覆盖上一轮会话与日志（一次运行只跑一次，
      // 但排队的这一次不会被丢弃）。
      if (
        hasLiveSessionForConfig(get(), projectId, config.name) ||
        hasLiveSubmission(get(), projectId, opts?.submissionKey)
      ) {
        try {
          await waitForNoLiveSubmission(api, projectId, {
            submissionKey: opts?.submissionKey,
            configName: config.name,
          });
        } catch (error) {
          // 等待超时/取消：落项目 console + 通知后放弃本次（不静默挂起）。
          get().pushLaunchConsole(projectId, 'err', String(error));
          notifyError(String(error));
          return null;
        }
        if (isProjectLaunchBusy(get(), projectId)) return null;
      }
      const workspaceRoot = activeWorkspaceRoot(projectId);
      if (opts?.reset !== false) get().beginLaunch(projectId);
      get().setLaunchingFor(projectId, true);
      try {
        const info = await launchSession(
          projectId,
          config,
          () => dapStartSessionConfig(projectId, workspaceRoot, config),
          opts?.originSource,
          opts?.submissionKey,
          opts?.operation,
        );
        setIntent(info.sessionId, config);
        return info;
      } finally {
        get().setLaunchingFor(projectId, false);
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
    attachSession: (info, originSource, submissionKey) => {
      registerSession(info, true, originSource, 'beginFlow', submissionKey);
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
