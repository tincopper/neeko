import { useSyncExternalStore } from 'react';

import type { BooleanPreference } from '@/shared/utils/booleanPreference';

/**
 * 把一个 {@link BooleanPreference} 变成**响应式** hook（hook 工厂，模块作用域调用一次）。
 *
 * 与 `useGithubProviderPreference` / `useTasksMaximizedPreference` 的关系：那两个都是本工厂的
 * 实例，差异只有 key 与对外的字段名 —— 订阅机制（listener 集合 + 内存快照 + `storage` 事件）
 * 只有一份。
 *
 * # 三条契约（每条都对应一个已踩过的坑）
 *
 * 1. **setter 先更新内存快照，再尽力写 storage，最后通知订阅者。**
 *    只通知不更新快照时，storage 被禁（隐私模式 / 配额满）会让按钮**可见但点了没反应** ——
 *    快照永远从 storage 读，而 storage 永远是旧值。
 * 2. 快照是**原始布尔值**，不是对象字面量 —— 否则 `useSyncExternalStore` 每帧判不等。
 * 3. **最后一个订阅者离开时清空快照** —— 否则下一个挂载的组件会读到上一个会话的陈旧值
 *    （测试之间也会互相污染）。
 *
 * # 为什么状态在闭包里而不是模块级变量
 *
 * 每个偏好各调一次工厂，各自持有自己的 listener 集合与快照。写成模块级变量会让两个偏好
 * 共用一份快照 —— 切一个另一个跟着变。
 */
export function createBooleanPreferenceHook(preference: BooleanPreference): () => {
  value: boolean;
  setValue: (value: boolean) => void;
} {
  const listeners = new Set<() => void>();
  let snapshot: boolean | undefined;

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent): void => {
      // `key === null` = `localStorage.clear()`：回到默认值。
      if (event.key !== preference.storageKey && event.key !== null) return;
      snapshot = event.key === null ? false : event.newValue === 'true';
      notify();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
      if (listeners.size === 0) snapshot = undefined;
    };
  };

  const getSnapshot = (): boolean => {
    snapshot ??= preference.read();
    return snapshot;
  };

  const getServerSnapshot = (): boolean => false;

  const setValue = (value: boolean): void => {
    snapshot = value;
    preference.write(value);
    notify();
  };

  return function useBooleanPreference() {
    const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
    return { value, setValue };
  };
}
