/**
 * localStorage 边界：读取 / 写入 / 清理 open pages 快照。
 */
import { OPEN_PAGES_MAX_BYTES, OPEN_PAGES_STORAGE_KEY } from './constants';
import { parseOpenPagesSnapshot } from './parse';
import type { PersistedOpenPagesSnapshot } from './types';

// ─── storage 边界 ─────────────────────────────────────────────────────────

function storageOrNull(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    // 隐私模式 / 被禁用时取属性本身就抛（见 state-management「机器级呈现偏好」）。
    return null;
  }
}

/** 读取并校验快照；损坏 / 未知版本时清掉键并返回 `null`。 */
export function readOpenPagesSnapshot(): PersistedOpenPagesSnapshot | null {
  const storage = storageOrNull();
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(OPEN_PAGES_STORAGE_KEY);
  } catch {
    return null;
  }
  const snapshot = parseOpenPagesSnapshot(raw);
  if (!snapshot && raw) {
    try {
      storage.removeItem(OPEN_PAGES_STORAGE_KEY);
    } catch {
      /* 清不掉也无所谓：下次读到仍会走「无记录」分支 */
    }
  }
  return snapshot;
}

/** 写入快照。超限 / storage 不可用返回 `false`（调用方保留上一份成功写入的值）。 */
export function writeOpenPagesSnapshot(json: string): boolean {
  if (json.length > OPEN_PAGES_MAX_BYTES) return false;
  const storage = storageOrNull();
  if (!storage) return false;
  try {
    storage.setItem(OPEN_PAGES_STORAGE_KEY, json);
    return true;
  } catch {
    return false;
  }
}

/** 仅供测试：清空快照键。 */
export function clearOpenPagesSnapshot(): void {
  const storage = storageOrNull();
  if (!storage) return;
  try {
    storage.removeItem(OPEN_PAGES_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
