import type { DapSessionInfo } from '../../types';

import { CLEAR_EXPANSION } from './shared';
import type { DebugSessionRecord } from './types';

let createdSeq = 0;

/**
 * 清空一条 session 的**全部调试上下文**（帧 / 变量 / 位置 / 代际 / 展开缓存 / 错误）。
 *
 * `locationSeq` 仍 +1：清空也是一次位置变更，编辑器侧靠序号识别「位置变了」，
 * 只把 `location` 置 null 而不动序号会让旧的跟随记录仍被判为「同一次事件」。
 */
export function resetSessionRecord(record: DebugSessionRecord): DebugSessionRecord {
  return {
    ...record,
    frames: [],
    variables: [],
    selectedFrameId: null,
    location: null,
    locationSeq: record.locationSeq + 1,
    generation: null,
    ...CLEAR_EXPANSION,
    error: null,
  };
}

export function createSessionRecord(info: DapSessionInfo): DebugSessionRecord {
  return {
    info,
    createdSeq: ++createdSeq,
    requestId: null,
    attemptId: null,
    originSource: null,
    submissionKey: null,
    frames: [],
    variables: [],
    selectedFrameId: null,
    location: null,
    locationSeq: 0,
    generation: null,
    ...CLEAR_EXPANSION,
    consoleLines: [],
    error: null,
    lastLaunch: null,
  };
}

export function resetCreatedSeqForTest(): void {
  createdSeq = 0;
}
