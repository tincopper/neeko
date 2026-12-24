import { useCallback, useEffect, useRef, useState } from 'react';

import type { SelectionAiResult } from './types';

/**
 * 「点击 → 异步执行 → 失败上报」的唯一实现（胶囊与面板共用）。
 *
 * 抽出的直接原因：防重复点击（busy 守卫）、卸载后不再 setState、失败兜底文案这三件事，
 * 在 `SelectionAiPanel`（内联错误条）与 `SelectionAiTrigger`（通知中心）各写了一遍。
 * **错误去向由调用方注入**（`onError`）：机制在这里收敛，UI 策略不被 hook 猜。
 */
export function useBusyAction(): {
  busy: boolean;
  /**
   * 执行 `action`；busy 中直接忽略（防重复点击）。
   * 失败时用 `result.error ?? fallbackError` 调 `onError`；卸载后不再触碰 state。
   */
  run: (
    action: () => Promise<SelectionAiResult>,
    onError: (message: string) => void,
    fallbackError: string,
  ) => Promise<void>;
} {
  const [busy, setBusy] = useState(false);
  /** 异步回来时组件可能已卸载：此时不得再 setState（无意义且会告警）。 */
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = useCallback(
    async (
      action: () => Promise<SelectionAiResult>,
      onError: (message: string) => void,
      fallbackError: string,
    ) => {
      if (busy) return;
      setBusy(true);
      const result = await action();
      if (!mountedRef.current) return;
      setBusy(false);
      if (!result.ok) onError(result.error ?? fallbackError);
    },
    [busy],
  );

  return { busy, run };
}
