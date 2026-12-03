import { useCallback, useState } from 'react';

import { updaterApi } from '../api/updaterApi';
import { downloadPercent, isBusy, shouldShowIndicator } from '../model/notifyPolicy';
import { useUpdaterStore } from '../store/updaterStore';
import type { UpdateStatus } from '../types';

/** 把 IPC 拒绝值转成可展示文本（AppError 可能是对象）。 */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

export interface UseUpdater {
  status: UpdateStatus;
  skippedVersion: string | null;
  /** 顶部栏入口是否应出现（展示策略）。 */
  visible: boolean;
  /** 是否处于已发起未结束的操作（禁用重复点击）。 */
  busy: boolean;
  /** 下载百分比；不确定时为 `null`。 */
  percent: number | null;
  /** 最近一次命令被拒绝的原因（不覆盖后端的权威状态）。 */
  actionError: string | null;
  check: () => Promise<void>;
  download: () => Promise<void>;
  installAndRestart: () => Promise<void>;
  skipVersion: (version: string) => void;
  unskipVersion: () => void;
  clearActionError: () => void;
}

/**
 * 更新域公开 hook：读 store 快照 + 提供操作。
 *
 * 命令失败（Busy / 未下载等）**不伪造状态**：后端仍是权威，这里只记录 `actionError`
 * 供 UI 就地提示，避免前端把「我请求过什么」记成第二份状态（红线 17）。
 */
export function useUpdater(): UseUpdater {
  const status = useUpdaterStore((state) => state.status);
  const skippedVersion = useUpdaterStore((state) => state.skippedVersion);
  const skipVersion = useUpdaterStore((state) => state.skipVersion);
  const unskipVersion = useUpdaterStore((state) => state.unskipVersion);
  const [actionError, setActionError] = useState<string | null>(null);

  const run = useCallback(async (operation: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await operation();
    } catch (error: unknown) {
      setActionError(errorMessage(error));
    }
  }, []);

  const check = useCallback(() => run(updaterApi.check), [run]);
  const download = useCallback(() => run(updaterApi.download), [run]);
  const installAndRestart = useCallback(() => run(updaterApi.installAndRestart), [run]);
  const clearActionError = useCallback(() => setActionError(null), []);

  return {
    status,
    skippedVersion,
    visible: shouldShowIndicator(status, skippedVersion),
    busy: isBusy(status),
    percent: downloadPercent(status),
    actionError,
    check,
    download,
    installAndRestart,
    skipVersion,
    unskipVersion,
    clearActionError,
  };
}
