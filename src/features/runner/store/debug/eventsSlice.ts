import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { DAP_ATTEMPT_EVENT, DAP_EVENT, DAP_SESSION_STATUS_EVENT } from '@/shared/events';
import { safeUnlisten } from '@/shared/utils/safeUnlisten';
import { stripAnsi } from '@/shared/utils/stripAnsi';

import type { DebugAttemptEvent } from '../../debug/operationContracts';
import type { ConsoleLine, DapEventPayload, DapSessionInfo } from '../../types';
import { isCodelldbNoise } from '../../utils/consoleFilter';
import { languageHooks } from '../languageHooks';

import { createSessionRecord } from './sessionRecord';
import {
  CLEAR_EXPANSION,
  endedSessionRecord,
  isTerminalSessionStatus,
  notifyError,
  patchSessionRecord,
  withSessionRecord,
} from './shared';
import type { DebugEventsSlice, DebugSliceCreator } from './types';

const TERMINAL = new Set(['terminated', 'ended']);

export const createEventsSlice: DebugSliceCreator<DebugEventsSlice> = (set, get) => {
  const ensurePlaceholder = (payload: DapEventPayload): boolean => {
    if (get().sessionsById[payload.sessionId]) return true;
    if (TERMINAL.has((payload.body as { status?: string })?.status ?? payload.kind)) {
      // 终态早于会话注册到达（快速退出的测试进程）：记墓碑，等 registerSession 消费成终态。
      get().markSessionTerminatedEarly(payload.sessionId);
      return false;
    }
    const record = createSessionRecord({
      sessionId: payload.sessionId,
      projectId: payload.projectId,
      projectPath: '',
      configName: '',
      status: payload.kind === 'stopped' ? 'stopped' : 'starting',
    });
    set(withSessionRecord(get(), record));
    return true;
  };

  const updateStatus = (sessionId: string, status: string, statusMessage?: string | null) => {
    const record = get().sessionsById[sessionId];
    if (!record) return;
    // 终态粘滞：已 terminated/ended 的会话不得被迟到事件写回 running/stopped/starting。
    if (isTerminalSessionStatus(record.info.status)) return;
    if (TERMINAL.has(status)) {
      // 进入终态经 withSessionRecord 同步剪同名旧终态（live 兄弟先后结束只留最新一条）。
      set(
        withSessionRecord(get(), {
          ...endedSessionRecord(record, record, statusMessage ?? 'Session terminated'),
          info: { ...record.info, status, statusMessage },
          location: null,
        }),
      );
      return;
    }
    set(patchSessionRecord(get(), sessionId, { info: { ...record.info, status, statusMessage } }));
  };

  return {
    subscribeEvents: async () => {
      const unsubs: UnlistenFn[] = [];
      unsubs.push(
        await listen<DebugAttemptEvent>(DAP_ATTEMPT_EVENT, (event) => {
          get().applyAttemptEvent(event.payload.attempt);
        }),
      );
      unsubs.push(
        await listen<DapEventPayload>(DAP_EVENT, (event) => {
          const payload = event.payload;
          if (!ensurePlaceholder(payload)) return;
          const id = payload.sessionId;
          const record = get().sessionsById[id];
          if (!record) return;
          if (payload.kind === 'stopped') {
            if (isTerminalSessionStatus(record.info.status)) return;
            updateStatus(id, 'stopped');
            void get().refreshStackAndVars(id);
          } else if (payload.kind === 'continued') {
            if (isTerminalSessionStatus(record.info.status)) return;
            set(
              patchSessionRecord(get(), id, {
                info: { ...record.info, status: 'running' },
                location: null,
                generation: null,
                locationSeq: record.locationSeq + 1,
                ...CLEAR_EXPANSION,
              }),
            );
          } else if (payload.kind === 'terminated') {
            updateStatus(id, 'terminated');
            get().pushSessionConsole(id, 'sys', 'Session terminated');
          } else if (payload.kind === 'output') {
            const output = payload.body as { output?: string; category?: string };
            const text = stripAnsi(output.output ?? '').replace(/\n$/, '');
            if (!text || isCodelldbNoise(text)) return;
            const kind: ConsoleLine['kind'] =
              output.category === 'stderr' ? 'err' : output.category === 'console' ? 'sys' : 'out';
            for (const part of text.split('\n')) get().pushSessionConsole(id, kind, part);
            const verdict = text
              .split('\n')
              .flatMap((part) =>
                (languageHooks()?.all() ?? []).map((module) =>
                  module.debugHooks?.inspectConsoleLine?.(part, { sessionId: id }),
                ),
              )
              .find((value) => value != null);
            if (verdict) {
              get().pushSessionConsole(id, 'err', verdict.message);
              void get().stop(id);
              notifyError(verdict.message);
            }
            if (output.category === 'stdout' || output.category === 'stderr') {
              const owner = get().sessionsById[id]?.info.projectId;
              if (owner) get().openPanel(owner, 'console');
            }
          } else if (payload.kind === 'session') {
            const status = (payload.body as { status?: string })?.status;
            if (status) updateStatus(id, status);
          }
        }),
      );
      unsubs.push(
        await listen<DapSessionInfo>(DAP_SESSION_STATUS_EVENT, (event) => {
          const info = event.payload;
          const record = get().sessionsById[info.sessionId];
          if (!record && TERMINAL.has(info.status)) {
            // 会话注册响应尚未到达、终态状态已推送：先记墓碑（见 DebugSessionSlice 注释）。
            get().markSessionTerminatedEarly(info.sessionId);
            return;
          }
          if (!record) {
            set(withSessionRecord(get(), createSessionRecord(info)));
            return;
          }
          const merged = {
            ...record.info,
            projectId: record.info.projectId || info.projectId,
            projectPath: record.info.projectPath || info.projectPath,
            configName: record.info.configName || info.configName,
          };
          if (
            merged.projectId !== record.info.projectId ||
            merged.projectPath !== record.info.projectPath ||
            merged.configName !== record.info.configName
          ) {
            set(patchSessionRecord(get(), info.sessionId, { info: merged }));
          }
          updateStatus(info.sessionId, info.status, info.statusMessage);
        }),
      );
      return () => {
        for (const unsubscribe of unsubs) safeUnlisten(unsubscribe)();
      };
    },
  };
};
