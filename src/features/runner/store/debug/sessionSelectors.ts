import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { DapSessionInfo } from '../../types';

import type { DebugSessionRecord, DebugStore } from './types';

/** 项目是否有在途的调试启动链（构建中或 DAP 启动中）。 */
export function isProjectLaunchBusy(
  state: Pick<DebugStore, 'launchingProjects' | 'buildProgressByProject'>,
  projectId: ProjectId | null,
): boolean {
  return (
    !!projectId &&
    (!!state.launchingProjects?.[projectId] || !!state.buildProgressByProject?.[projectId])
  );
}

export function isLiveDebugSession(
  info: Pick<DapSessionInfo, 'sessionId' | 'status'> | null | undefined,
): boolean {
  return !!info?.sessionId && info.status !== 'terminated' && info.status !== 'ended';
}

export function sessionsForProject(
  state: Pick<DebugStore, 'sessionsById'>,
  projectId: ProjectId | null,
): DebugSessionRecord[] {
  if (!projectId) return [];
  return Object.values(state.sessionsById)
    .filter((record) => record.info.projectId === projectId)
    .sort(
      (a, b) => a.createdSeq - b.createdSeq || a.info.sessionId.localeCompare(b.info.sessionId),
    );
}

export function selectedSessionIdForProject(
  state: Pick<DebugStore, 'sessionsById' | 'selectedSessionIdByProject'>,
  projectId: ProjectId | null,
): string | null {
  if (!projectId) return null;
  const selected = state.selectedSessionIdByProject[projectId];
  if (selected && state.sessionsById[selected]?.info.projectId === projectId) return selected;
  return sessionsForProject(state, projectId).at(-1)?.info.sessionId ?? null;
}

export function selectedSessionForProject(
  state: Pick<DebugStore, 'sessionsById' | 'selectedSessionIdByProject'>,
  projectId: ProjectId | null,
): DebugSessionRecord | null {
  const id = selectedSessionIdForProject(state, projectId);
  return id ? (state.sessionsById[id] ?? null) : null;
}

export function selectedSessionInfoForProject(
  state: Pick<DebugStore, 'sessionsById' | 'selectedSessionIdByProject'>,
  projectId: ProjectId | null,
): DapSessionInfo | null {
  return selectedSessionForProject(state, projectId)?.info ?? null;
}

/** 同项目同 configName 是否已有 live 会话（重复提交 DAP 启动的校验）。 */
export function hasLiveSessionForConfig(
  state: Pick<DebugStore, 'sessionsById'>,
  projectId: ProjectId | null,
  configName: string,
): boolean {
  if (!projectId || !configName || !state.sessionsById) return false;
  return Object.values(state.sessionsById).some(
    (record) =>
      record.info.projectId === projectId &&
      record.info.configName === configName &&
      isLiveDebugSession(record.info),
  );
}

/** 同项目同提交目标（`submissionKey`）是否已有 live 会话。 */
export function hasLiveSubmission(
  state: Pick<DebugStore, 'sessionsById'>,
  projectId: ProjectId | null,
  submissionKey: string | null | undefined,
): boolean {
  if (!projectId || !submissionKey || !state.sessionsById) return false;
  return Object.values(state.sessionsById).some(
    (record) =>
      record.info.projectId === projectId &&
      record.submissionKey === submissionKey &&
      isLiveDebugSession(record.info),
  );
}

/** 等待上限：防后端会话僵死（永不进终态）时排队无限挂起。正常结束在毫秒级，10 分钟只兜僵死。 */
export const LIVE_SESSION_WAIT_TIMEOUT_MS = 10 * 60 * 1000;

/** 等待器所需的 store 面：读快照 + 订阅变化（zustand api 的结构子集，slice 传 api、执行层传 store 本身）。 */
export interface NoLiveSubmissionWaitStore {
  getState: () => Pick<DebugStore, 'sessionsById'>;
  subscribe: (listener: (state: DebugStore) => void) => () => void;
}

export interface WaitForNoLiveSubmissionOptions {
  submissionKey?: string | null;
  configName?: string;
  /** 超时毫秒；`false` = 不设上限。缺省 `LIVE_SESSION_WAIT_TIMEOUT_MS`；超时以 Error 拒绝，由调用方翻译为各自失败出口。 */
  timeoutMs?: number | false;
  /** 取消信号：abort 后以 `AbortError` 拒绝。 */
  signal?: AbortSignal;
}

/**
 * 等待同名（`configName`）/ 同提交目标（`submissionKey`）的 live 会话结束。
 *
 * 重复提交不再被拒绝：前一个同名任务仍在运行时，当前提交排队，直到它进入终态
 * 才继续（由调用方随后重新走启动链）。订阅 store 变化即时复核（无轮询）；
 * 超时/取消以拒绝收尾——无界等待等于把快速拒绝换成静默挂起，须显式兜底。
 */
export async function waitForNoLiveSubmission(
  store: NoLiveSubmissionWaitStore,
  projectId: ProjectId | null,
  opts: WaitForNoLiveSubmissionOptions = {},
): Promise<void> {
  const blocked = (): boolean => {
    const state = store.getState();
    return (
      hasLiveSubmission(state, projectId, opts.submissionKey) ||
      hasLiveSessionForConfig(state, projectId, opts.configName ?? '')
    );
  };
  if (!blocked()) return;
  const label = opts.configName || opts.submissionKey || String(projectId);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let unsubscribe: () => void = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = (): void => {
      const error = new Error(`Waiting for "${label}" to end was aborted`);
      error.name = 'AbortError';
      finish(error);
    };
    unsubscribe = store.subscribe(() => {
      if (!blocked()) finish();
    });
    const timeoutMs = opts.timeoutMs === undefined ? LIVE_SESSION_WAIT_TIMEOUT_MS : opts.timeoutMs;
    if (timeoutMs !== false) {
      timer = setTimeout(
        () =>
          finish(new Error(`Timed out waiting for the running debug session "${label}" to end`)),
        timeoutMs,
      );
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
