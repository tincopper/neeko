import { useEffect } from 'react';

import { updaterApi } from '../api/updaterApi';

/** 启动后首次检查的延迟：避开 PTY / LSP 恢复的高峰。 */
export const AUTO_CHECK_STARTUP_DELAY_MS = 10_000;
/** 周期检查间隔：桌面应用常常连开数天。 */
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface AutoCheckTiming {
  startupDelayMs?: number;
  intervalMs?: number;
}

/**
 * 自动检查：启动延迟 + 周期触发，失败**静默**（离线/发布中不该打扰用户）。
 *
 * 只负责「何时检查」，不消费状态 —— 快照由 `useUpdaterBridge` 统一写入 store。
 */
export function useAutoUpdateCheck(enabled: boolean, timing: AutoCheckTiming = {}): void {
  const { startupDelayMs = AUTO_CHECK_STARTUP_DELAY_MS, intervalMs = AUTO_CHECK_INTERVAL_MS } =
    timing;

  useEffect(() => {
    if (!enabled) return undefined;

    const silentCheck = () => {
      updaterApi.check().catch(() => {
        // 自动检查失败保持静默；状态若已推进为 Failed，About 页仍会如实展示。
      });
    };

    const startupTimer = window.setTimeout(silentCheck, startupDelayMs);
    const intervalTimer = window.setInterval(silentCheck, intervalMs);

    return () => {
      window.clearTimeout(startupTimer);
      window.clearInterval(intervalTimer);
    };
  }, [enabled, startupDelayMs, intervalMs]);
}
