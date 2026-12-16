import { useCallback, useEffect, useState } from 'react';

import { updaterApi } from '../api/updaterApi';
import type { Changelog } from '../types';

export type ChangelogStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface ChangelogState {
  status: ChangelogStatus;
  changelog: Changelog | null;
  message?: string;
}

export interface UseChangelog {
  state: ChangelogState;
  reload: () => void;
}

const IDLE: ChangelogState = { status: 'idle', changelog: null };

/** 把 IPC 拒绝值转成可展示文本（AppError 可能是对象）。 */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/**
 * 按需拉取聚合 changelog 的局部状态 hook（不入全局 store —— 后端已缓存）。
 *
 * `enabled` 变 true 时拉取一次；变 false / 卸载时丢弃在途结果；再次启用会重新拉取。
 * 重新拉取通过 `reload()` 触发（失败后重试 / 手动刷新）。
 */
export function useChangelog(enabled: boolean): UseChangelog {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<ChangelogState>(IDLE);

  useEffect(() => {
    if (!enabled) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- enabled 变 false 同步复位（项目既有模式）
      setState((prev) => (prev.status === 'idle' ? prev : IDLE));
      return undefined;
    }

    let disposed = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- enabled / reload 驱动重拉（项目既有模式）
    setState({ status: 'loading', changelog: null });
    updaterApi
      .changelog()
      .then((changelog) => {
        if (!disposed) setState({ status: 'ready', changelog });
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setState({ status: 'error', changelog: null, message: errorMessage(error) });
        }
      });

    return () => {
      disposed = true;
    };
  }, [enabled, nonce]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);

  return { state, reload };
}
