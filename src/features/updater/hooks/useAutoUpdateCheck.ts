import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect } from 'react';

import { updaterApi } from '../api/updaterApi';

/** 启动后首次检查的延迟：避开 PTY / LSP 恢复的高峰。 */
export const AUTO_CHECK_STARTUP_DELAY_MS = 10_000;
/** 周期检查间隔：桌面应用常常连开数天。 */
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/**
 * 窗口重新聚焦时的最小间隔。
 *
 * 桌面应用的常态是「一直开着」：发布新版本时，距下一次周期检查可能还有好几个小时。
 * 聚焦是「用户回来了」的唯一可靠信号，但切来切去不该反复打远端 —— 这里去抖。
 */
export const AUTO_CHECK_FOCUS_MIN_GAP_MS = 30 * 60 * 1000;
/**
 * 失败退避：静默重试，但不必等到下一个周期。
 *
 * 启动时的一次网络抖动曾让应用瞎 6 小时（用户只能靠手动检查发现新版本）。退避只决定
 * 「下一次何时重试」，状态仍由后端推进为 `Failed`，About 页如实展示。
 */
export const AUTO_CHECK_RETRY_DELAYS_MS: readonly number[] = [
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
];

export interface AutoCheckTiming {
  startupDelayMs?: number;
  intervalMs?: number;
  focusMinGapMs?: number;
  retryDelaysMs?: readonly number[];
}

/**
 * 订阅窗口聚焦（Tauri 环境才有；浏览器调试 / 单测里退化为永不触发）。
 *
 * 与 `useGitStatusEventsSync` 用同一判据：`__TAURI_INTERNALS__` 缺失时不注册监听。
 */
async function listenForFocus(onFocus: () => void): Promise<() => void> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return () => {};
  }
  return getCurrentWindow().onFocusChanged(({ payload: focused }) => {
    if (focused) onFocus();
  });
}

/**
 * 自动检查：启动延迟 + 周期触发 + **窗口重新聚焦**触发，失败退避重试且**静默**。
 *
 * 只负责「何时检查」，不消费状态 —— 快照由 `useUpdaterBridge` 统一写入 store。
 *
 * 为什么不是一个 `setInterval`：退避重试与聚焦触发都要求「上一次结束后再决定下一次」，
 * 固定节拍表达不了这两件事。因此改成自调度的单链定时器：任一触发都先取消在途定时器，
 * 完成后按「成功 ⇒ 周期 / 失败 ⇒ 退避」重排。
 */
export function useAutoUpdateCheck(enabled: boolean, timing: AutoCheckTiming = {}): void {
  const {
    startupDelayMs = AUTO_CHECK_STARTUP_DELAY_MS,
    intervalMs = AUTO_CHECK_INTERVAL_MS,
    focusMinGapMs = AUTO_CHECK_FOCUS_MIN_GAP_MS,
    retryDelaysMs = AUTO_CHECK_RETRY_DELAYS_MS,
  } = timing;

  useEffect(() => {
    if (!enabled) return undefined;

    let disposed = false;
    let inFlight = false;
    let failures = 0;
    // 以「现在」为起点：启动那一刻的聚焦事件不该绕过 `startupDelayMs` 的错峰。
    let lastFinishedAt = Date.now();
    let timer: number | undefined;

    const nextDelay = (): number => {
      if (failures === 0) return intervalMs;
      return retryDelaysMs[failures - 1] ?? intervalMs;
    };

    const schedule = (delayMs: number) => {
      if (disposed) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void run();
      }, delayMs);
    };

    const run = async () => {
      if (disposed || inFlight) return;
      inFlight = true;
      window.clearTimeout(timer);
      try {
        // 后台静默检查不透出 `Checking`，也不会让已知可用更新消失；失败按可重试性计次。
        const status = await updaterApi.checkBackground();
        if (status.kind === 'failed' && status.retryable) failures += 1;
        else failures = 0;
      } catch {
        // 自动检查失败保持静默（离线 / 发布中不该打扰用户）；状态由后端推进为 `Failed`，
        // About 页仍会如实展示。这里只决定下一次何时重试。
        failures += 1;
      } finally {
        inFlight = false;
        lastFinishedAt = Date.now();
        if (!disposed) schedule(nextDelay());
      }
    };

    const onFocus = () => {
      if (disposed || inFlight) return;
      if (Date.now() - lastFinishedAt < focusMinGapMs) return;
      void run();
    };

    const unlisten = listenForFocus(onFocus);
    schedule(startupDelayMs);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      void unlisten.then((stop) => stop());
    };
  }, [enabled, startupDelayMs, intervalMs, focusMinGapMs, retryDelaysMs]);
}
