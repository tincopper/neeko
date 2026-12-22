import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useTasksMaximizedPreference } from '../useTasksMaximizedPreference';

/**
 * 本文件只钉**本域专有的事实**：storage key 与默认值。
 *
 * 订阅机制（同窗口共享 / 跨窗口事件 / storage 被禁仍可交互 / 快照生命周期）由
 * `useBooleanPreference.test.ts` 统一覆盖 —— 这里重复一遍只是在测同一个工厂。
 */
const TASKS_MAXIMIZED_STORAGE_KEY = 'neeko.work-items.maximized';

beforeEach(() => {
  window.localStorage.clear();
});

describe('useTasksMaximizedPreference', () => {
  it('默认分栏态（false），且写的是本域那把 key', () => {
    const rendered = renderHook(() => useTasksMaximizedPreference());

    expect(rendered.result.current.maximized).toBe(false);

    act(() => rendered.result.current.setMaximized(true));

    expect(rendered.result.current.maximized).toBe(true);
    expect(window.localStorage.getItem(TASKS_MAXIMIZED_STORAGE_KEY)).toBe('true');
  });

  it('重启恢复：storage 里的 true 在挂载时就是铺满态', () => {
    window.localStorage.setItem(TASKS_MAXIMIZED_STORAGE_KEY, 'true');

    expect(renderHook(() => useTasksMaximizedPreference()).result.current.maximized).toBe(true);
  });
});
