import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useRef } from 'react';

import { safeUnlisten } from '@/shared/utils/safeUnlisten';

/**
 * 窗口重新获得焦点时触发回调（可选尾部去抖）。
 *
 * 纯浏览器调试路径无 `__TAURI_INTERNALS__` 时不订阅；回调与去抖时长经 ref 同步，
 * 引用变化不会导致重复订阅，卸载时统一清理计时器与监听。
 */
export function useWindowFocus(onFocus: () => void, debounceMs = 0): void {
  const latestRef = useRef({ onFocus, debounceMs });

  useEffect(() => {
    latestRef.current = { onFocus, debounceMs };
  }, [onFocus, debounceMs]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const unlistenPromise = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) return;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      const current = latestRef.current;
      if (current.debounceMs <= 0) {
        current.onFocus();
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        latestRef.current.onFocus();
      }, current.debounceMs);
    });

    return () => {
      if (timer !== null) clearTimeout(timer);
      unlistenPromise.then((unlisten) => safeUnlisten(unlisten)());
    };
  }, []);
}
