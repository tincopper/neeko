import { create } from 'zustand';

import type { UpdateStatus } from '../types';

/** 跳过版本的本地持久化键（只存用户偏好，不存状态 —— 状态由后端事件驱动）。 */
const SKIPPED_VERSION_KEY = 'neeko.updater.skippedVersion';

function readSkippedVersion(): string | null {
  try {
    return window.localStorage.getItem(SKIPPED_VERSION_KEY);
  } catch {
    // 隐私模式 / 禁用存储：跳过偏好退化为本次运行内有效。
    return null;
  }
}

function writeSkippedVersion(version: string | null): void {
  try {
    if (version) window.localStorage.setItem(SKIPPED_VERSION_KEY, version);
    else window.localStorage.removeItem(SKIPPED_VERSION_KEY);
  } catch {
    // 同上：持久化失败不影响本次会话内的提示抑制。
  }
}

interface UpdaterStore {
  /** 后端快照（事件整体替换）。 */
  status: UpdateStatus;
  /** 用户跳过的版本（本地偏好）。 */
  skippedVersion: string | null;
  setStatus: (status: UpdateStatus) => void;
  skipVersion: (version: string) => void;
  unskipVersion: () => void;
}

/**
 * 更新域状态 store：`useUpdaterBridge` 是唯一写入 `status` 的地方（事件 + 挂载快照），
 * 其余组件只读。多个消费点（顶部栏入口 / About 页）因此共享同一份快照。
 */
export const useUpdaterStore = create<UpdaterStore>((set) => ({
  status: { kind: 'idle' },
  skippedVersion: readSkippedVersion(),
  setStatus: (status) => set({ status }),
  skipVersion: (version) => {
    writeSkippedVersion(version);
    set({ skippedVersion: version });
  },
  unskipVersion: () => {
    writeSkippedVersion(null);
    set({ skippedVersion: null });
  },
}));
