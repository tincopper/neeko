import { listen } from '@tauri-apps/api/event';
import { useEffect } from 'react';

import { UPDATER_STATUS_EVENT } from '@/shared/events';

import { updaterApi } from '../api/updaterApi';
import { useUpdaterStore } from '../store/updaterStore';
import type { UpdateStatus } from '../types';

/**
 * 更新域的唯一桥接点（在组合根挂载一次）：
 * 1. 订阅 `updater://status`，事件到达即整体替换 store 快照；
 * 2. 挂载时读一次 `updater_get_status`，兜住「订阅建立之前」发出的状态。
 *
 * 先订阅再读快照：两者之间到达的事件不会丢（读到的旧值可能短暂覆盖，下一次事件即纠正；
 * 后端状态机保证同一时刻只有一次检查/下载，这个窗口内不会有并发写）。
 */
export function useUpdaterBridge(): void {
  const setStatus = useUpdaterStore((state) => state.setStatus);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    listen<UpdateStatus>(UPDATER_STATUS_EVENT, (event) => setStatus(event.payload))
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => {
        console.error('[updater] failed to subscribe status event:', error);
      });

    updaterApi
      .getStatus()
      .then((status) => {
        if (!disposed) setStatus(status);
      })
      .catch((error: unknown) => {
        console.error('[updater] failed to read initial status:', error);
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [setStatus]);
}
