import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { createBooleanPreference } from '@/shared/utils/booleanPreference';

import { createBooleanPreferenceHook } from '../useBooleanPreference';

const KEY = 'neeko.test.hookFlag';

beforeEach(() => {
  window.localStorage.clear();
});

describe('createBooleanPreferenceHook', () => {
  it('同窗口内共享：一个消费者写入，另一个立刻看到', () => {
    const useFlag = createBooleanPreferenceHook(createBooleanPreference(KEY));
    const first = renderHook(() => useFlag());
    const second = renderHook(() => useFlag());

    expect(first.result.current.value).toBe(false);
    expect(second.result.current.value).toBe(false);

    act(() => first.result.current.setValue(true));

    expect(first.result.current.value).toBe(true);
    expect(second.result.current.value).toBe(true);
    expect(window.localStorage.getItem(KEY)).toBe('true');
  });

  it('响应跨窗口 storage 事件', () => {
    const useFlag = createBooleanPreferenceHook(createBooleanPreference(KEY));
    const rendered = renderHook(() => useFlag());

    window.localStorage.setItem(KEY, 'true');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: 'true' }));
    });

    expect(rendered.result.current.value).toBe(true);
  });

  it('storage.clear()（key === null）回到默认值', () => {
    const useFlag = createBooleanPreferenceHook(createBooleanPreference(KEY));
    const rendered = renderHook(() => useFlag());

    act(() => rendered.result.current.setValue(true));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null }));
    });

    expect(rendered.result.current.value).toBe(false);
  });

  it('storage 被禁时仍可交互：写入失败也更新内存快照', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => ({
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      }),
    });

    try {
      const useFlag = createBooleanPreferenceHook(createBooleanPreference(KEY));
      const first = renderHook(() => useFlag());
      const second = renderHook(() => useFlag());

      act(() => first.result.current.setValue(true));

      expect(first.result.current.value).toBe(true);
      expect(second.result.current.value).toBe(true);
    } finally {
      Object.defineProperty(window, 'localStorage', descriptor);
    }
  });

  it('storage 不可用时读回默认值', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError');
      },
    });

    try {
      const useFlag = createBooleanPreferenceHook(createBooleanPreference(KEY));
      expect(renderHook(() => useFlag()).result.current.value).toBe(false);
    } finally {
      Object.defineProperty(window, 'localStorage', descriptor);
    }
  });

  it('最后一个订阅者离开后不残留快照（下一个挂载读 storage）', () => {
    const useFlag = createBooleanPreferenceHook(createBooleanPreference(KEY));
    const first = renderHook(() => useFlag());

    act(() => first.result.current.setValue(true));
    first.unmount();

    // 另一个窗口把值改回 false；新挂载必须读到 storage 的事实，而不是上一个会话的快照。
    window.localStorage.setItem(KEY, 'false');
    const second = renderHook(() => useFlag());

    expect(second.result.current.value).toBe(false);
  });
});
