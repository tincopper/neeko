import { useCallback, useEffect, useRef, useState } from 'react';

/** 刷新结束后至少保持忙碌态的时长，避免快速刷新完全看不见反馈。 */
export const MIN_VISIBLE_MS = 300;

export interface RefreshAction {
  /** 刷新请求或最小可见窗口仍在进行。 */
  busy: boolean;
  /** 触发刷新；在已有刷新进行时忽略重复点击。 */
  onRefresh: () => void;
}

/**
 * 为没有现成 loading 字段的刷新动作提供统一的 in-flight 状态。
 *
 * 该 hook 只负责动作的并发闸、最小可见窗口和卸载清理；数据与错误仍由调用方的原有
 * hook/store 负责。组件层应把返回的 `busy` 传给受控的 RefreshIconButton。
 */
export function useRefreshAction(run: () => Promise<unknown>): RefreshAction {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const runRef = useRef(run);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timerResolveRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    runRef.current = run;
  }, [run]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      timerResolveRef.current?.();
      timerResolveRef.current = null;
    };
  }, []);

  const onRefresh = useCallback(() => {
    if (busyRef.current) return;

    busyRef.current = true;
    setBusy(true);
    const startedAt = performance.now();

    void (async () => {
      try {
        await runRef.current();
      } catch (error) {
        console.error('[refresh] Refresh failed', error);
      }

      if (!mountedRef.current) {
        busyRef.current = false;
        return;
      }

      const remaining = Math.max(0, MIN_VISIBLE_MS - (performance.now() - startedAt));
      if (remaining > 0) {
        await new Promise<void>((resolve) => {
          timerResolveRef.current = resolve;
          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            timerResolveRef.current = null;
            resolve();
          }, remaining);
        });
      }

      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    })();
  }, []);

  return { busy, onRefresh };
}
