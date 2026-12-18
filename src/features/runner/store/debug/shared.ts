import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { StopLocationState } from '../../stopLocation';
import type { BreakpointEntry, DapSessionInfo } from '../../types';

import type { DebugSessionRecord, DebugStore } from './types';

export const EMPTY_BP_ENTRIES: readonly BreakpointEntry[] = Object.freeze([]);
export const CLEAR_EXPANSION = {
  childrenByRef: {},
  expandedRefs: {},
  loadingRefs: {},
  varErrors: {},
} as const;

export function isBreakpointEffective(enabled: boolean, muted: boolean): boolean {
  return enabled && !muted;
}

export function toVisualEntries(
  entries: readonly BreakpointEntry[],
  muted: boolean,
): { line: number; enabled: boolean }[] {
  return entries.map((entry) => ({
    line: entry.line,
    enabled: isBreakpointEffective(entry.enabled, muted),
  }));
}

export function breakpointSyncKey(
  absFilePath: string,
  visual: readonly { line: number; enabled: boolean }[],
): string {
  return `${absFilePath}:${visual.map((entry) => `${entry.line}:${entry.enabled ? 1 : 0}`).join(',')}`;
}

export function notifyError(message: string) {
  useNotificationStore.getState().addNotification({ type: 'error', title: 'Debug', message });
}

export function logDebugStackError(msg: string) {
  console.warn('[debug]', msg);
}

let consoleSeq = 0;
export function nextConsoleSeq(): string {
  return `c-${++consoleSeq}`;
}

export function isLiveSession(session: DapSessionInfo | null | undefined): boolean {
  return !!session?.sessionId && session.status !== 'terminated' && session.status !== 'ended';
}

/** 会话是否已进入终态（terminated / ended）—— 只有终态历史可被删除/去重。 */
export function isTerminalSessionStatus(status: string): boolean {
  return status === 'terminated' || status === 'ended';
}

/**
 * 剪掉与 `keepId` 同名（同项目、`configName` 非空相等或 `submissionKey` 相等）的
 * 其他**终态**记录：会话列表里同一测试的终态只留最新一条。
 *
 * 不变式须在每个「记录诞生 / 进入终态」的写入点调用，否则对应路径先建记录
 * （事件占位、状态事件直建）或同名 live 兄弟先后结束后，重复终态会永久残留：
 * - `registerSession`（新建与占位合并都算诞生）；
 * - 状态事件对未知会话的直建；
 * - 进入终态的转换（事件 `updateStatus`、`stop` / `stopSilent`）。
 *
 * live 记录永不剪（并发同名调试互不干扰）；`keep` 记录永不剪（它是最新一条）；
 * `configName` 与 `submissionKey` 都为空的占位记录不参与，返回原映射引用。
 */
export function pruneSameNameTerminalSessions(
  sessionsById: Record<string, DebugSessionRecord>,
  keepId: string,
): { sessionsById: Record<string, DebugSessionRecord>; prunedIds: string[] } {
  const keep = sessionsById[keepId];
  if (!keep) return { sessionsById, prunedIds: [] };
  const { projectId, configName } = keep.info;
  if (!configName && !keep.submissionKey) return { sessionsById, prunedIds: [] };
  let next: Record<string, DebugSessionRecord> | null = null;
  const prunedIds: string[] = [];
  for (const [id, rec] of Object.entries(sessionsById)) {
    if (id === keepId) continue;
    if (rec.info.projectId !== projectId) continue;
    if (!isTerminalSessionStatus(rec.info.status)) continue;
    const sameConfig = !!configName && rec.info.configName === configName;
    const sameSubmission = !!keep.submissionKey && rec.submissionKey === keep.submissionKey;
    if (!sameConfig && !sameSubmission) continue;
    next ??= { ...sessionsById };
    delete next[id];
    prunedIds.push(id);
  }
  return { sessionsById: next ?? sessionsById, prunedIds };
}

/** 剪枝后若被剪记录正是某项目当前选中项，把该槽位置空（selector 随后回退最新剩余会话）。 */
export function selectionPatchAfterPrune(
  state: DebugStore,
  prunedIds: readonly string[],
): Partial<DebugStore> {
  if (prunedIds.length === 0) return {};
  const selectedSessionIdByProject = { ...state.selectedSessionIdByProject };
  let changed = false;
  for (const [pid, selected] of Object.entries(selectedSessionIdByProject)) {
    if (selected && prunedIds.includes(selected)) {
      selectedSessionIdByProject[pid as ProjectId] = null;
      changed = true;
    }
  }
  return changed ? { selectedSessionIdByProject } : {};
}

/**
 * 记录写入的唯一漏斗：放入一份完整记录并同步执行同名终态剪枝不变式（见
 * `pruneSameNameTerminalSessions`）。建记录（注册 / 事件占位 / 事件直建）与
 * 进入终态（手动 Stop、事件 terminated）都必须经此入口——不变式靠结构而非
 * 调用方自觉维持，新增写入点漏调即与不变式脱节的问题在入口处消失。
 * 仅改 console 行的写入（`consoleSlice`）不经此入口：它们 spread 保留记录的
 * 身份字段（configName / submissionKey / status），不变式在构造上被保持。
 */
export function withSessionRecord(
  state: DebugStore,
  record: DebugSessionRecord,
): Partial<DebugStore> {
  const { sessionsById, prunedIds } = pruneSameNameTerminalSessions(
    { ...state.sessionsById, [record.info.sessionId]: record },
    record.info.sessionId,
  );
  return { sessionsById, ...selectionPatchAfterPrune(state, prunedIds) };
}

export function patchSessionRecord(
  state: DebugStore,
  sessionId: string,
  patch: Partial<DebugSessionRecord>,
): Partial<DebugStore> {
  const record = state.sessionsById[sessionId];
  if (!record) return {};
  const merged: DebugSessionRecord = { ...record, ...patch };
  // patch 把记录推入终态时同样执行剪枝不变式（status 也可经 patch 变更的写入点
  // 自动受约束，不必每个调用方记得补剪）；非终态 patch 只换记录本身。
  if (!isTerminalSessionStatus(merged.info.status)) {
    return { sessionsById: { ...state.sessionsById, [sessionId]: merged } };
  }
  return withSessionRecord(state, merged);
}

export function endedSessionRecord(
  record: DebugSessionRecord,
  locationState: StopLocationState,
  statusMessage = 'Session terminated',
): DebugSessionRecord {
  return {
    ...record,
    info: {
      ...record.info,
      status: 'terminated',
      statusMessage: record.info.statusMessage ?? statusMessage,
    },
    locationSeq: locationState.locationSeq + 1,
    generation: null,
    ...CLEAR_EXPANSION,
  };
}
