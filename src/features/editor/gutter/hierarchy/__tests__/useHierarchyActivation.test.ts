/**
 * `useHierarchyActivation` 的两条契约：
 *
 * 1. **执行器登记**：按 `projectionKey` 记进模块级旁表，卸载 / 切换时只撤回**自己的**键
 *    —— 隐藏 tab 的清理不得清掉活动编辑器的提示（多编辑器串扰的根因）。
 * 2. **活动态边沿**：被切走即撤回自己遗留的条目。
 *
 * 点击分流（0/1/N）本身是纯函数（`hierarchyDispatch.test`），这里只钉「同一条分流被
 * 注入到 store」与「跳转执行器拿到正确的上下文」。
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { renderHook } from '@testing-library/react';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HierarchyTarget } from '@/features/lsp';

import {
  useHierarchyCursorStore,
  type HierarchyOverlayEntry,
} from '../../../store/hierarchyCursorStore';
import { wakeHierarchyLensEffect } from '../hierarchyOverlay';
import { useHierarchyActivation } from '../useHierarchyActivation';

const navigateToLocation = vi.fn(async () => {});

const VIEW_REF = { current: null } as React.MutableRefObject<EditorView | null>;

function entry(count: number): HierarchyOverlayEntry {
  return {
    role: 'interface',
    count,
    targets: Array.from({ length: count }, (_, i) => target(`file:///i${i}.ts`, i)),
  };
}

function target(uri: string, line: number): HierarchyTarget {
  return { uri, line, character: 0, preview: '' };
}

interface Params {
  projectionKey?: string;
  isActive?: boolean;
}

function renderActivation({ projectionKey = 'tab-a', isActive = true }: Params = {}) {
  return renderHook(
    (props: Params) =>
      useHierarchyActivation({
        projectionKey: props.projectionKey ?? projectionKey,
        isActive: props.isActive ?? isActive,
        editorViewRef: VIEW_REF,
        projectPath: '/repo',
        projectId: 'p1',
        tabKey: 'p1',
        filePath: '/repo/a.ts',
        navigateToLocation,
      }),
    { initialProps: { projectionKey, isActive } },
  );
}

function resetStore() {
  useHierarchyCursorStore.setState({ projectionKey: null, entry: null, activate: null });
}

beforeEach(() => {
  navigateToLocation.mockClear();
  resetStore();
});

afterEach(resetStore);

describe('执行器登记（按 projectionKey 记键）', () => {
  it('挂载即登记；卸载只撤回自己的键', () => {
    const active = renderActivation({ projectionKey: 'tab-a' });
    useHierarchyCursorStore.getState().setEntry('tab-a', entry(1));
    expect(useHierarchyCursorStore.getState().activate).toBe(active.result.current);

    // 另一个编辑器（隐藏 tab）挂载 → 不得抢走当前持有者的执行器。
    const hidden = renderActivation({ projectionKey: 'tab-b', isActive: false });
    expect(useHierarchyCursorStore.getState().projectionKey).toBe('tab-a');
    expect(useHierarchyCursorStore.getState().activate).toBe(active.result.current);

    hidden.unmount();
    expect(useHierarchyCursorStore.getState().projectionKey).toBe('tab-a');
    expect(useHierarchyCursorStore.getState().entry).not.toBeNull();
  });

  it('点击提示走 0 静默 / 1 直跳 / N 开列表 同一条分流', () => {
    const { result } = renderActivation({ projectionKey: 'tab-a' });
    useHierarchyCursorStore.getState().setEntry('tab-a', entry(1));

    // 1 个目标 → 直跳（navigateToLocation 收到目标 uri + 行列）。
    useHierarchyCursorStore.getState().activate!(entry(1));
    expect(navigateToLocation).toHaveBeenCalledTimes(1);
    expect(navigateToLocation.mock.calls[0][0]).toMatchObject({ uri: 'file:///i0.ts' });

    // 0 个目标 → 静默（不跳、不弹列表）。
    navigateToLocation.mockClear();
    expect(() => useHierarchyCursorStore.getState().activate!(entry(0))).not.toThrow();
    expect(navigateToLocation).not.toHaveBeenCalled();

    // 返回的就是装配层交出去的那个执行器（两个入口共用同一份分流）。
    expect(result.current).toBe(useHierarchyCursorStore.getState().activate);
  });
});

describe('活动态边沿', () => {
  it('被切走即撤回自己遗留的条目（状态栏不显示隐藏文件的提示）', () => {
    const { rerender } = renderActivation({ projectionKey: 'tab-a', isActive: true });
    useHierarchyCursorStore.getState().setEntry('tab-a', entry(3));
    expect(useHierarchyCursorStore.getState().entry).toMatchObject({ count: 3 });

    rerender({ projectionKey: 'tab-a', isActive: false });
    expect(useHierarchyCursorStore.getState().entry).toBeNull();
  });

  it('非活动 tab 挂载不认领投影（也不清掉活动编辑器的条目）', () => {
    useHierarchyCursorStore.getState().setEntry('tab-a', entry(2));

    renderActivation({ projectionKey: 'tab-b', isActive: false });

    expect(useHierarchyCursorStore.getState()).toMatchObject({ projectionKey: 'tab-a' });
    expect(useHierarchyCursorStore.getState().entry).not.toBeNull();
  });

  it('切回活动 → 向视图派发唤醒 effect（非活动期间零请求，切回补跑一轮）', () => {
    const seen: boolean[] = [];
    const view = new EditorView({
      state: EditorState.create({
        doc: 'package main\n',
        extensions: [
          EditorView.updateListener.of((u) => {
            if (u.transactions.some((tr) => tr.effects.some((e) => e.is(wakeHierarchyLensEffect))))
              seen.push(true);
          }),
        ],
      }),
      parent: document.body,
    });
    VIEW_REF.current = view;

    const { rerender } = renderActivation({ projectionKey: 'tab-a', isActive: false });
    expect(seen).toEqual([]);

    rerender({ projectionKey: 'tab-a', isActive: true });
    expect(seen).toEqual([true]);

    view.destroy();
    VIEW_REF.current = null;
  });

  it('视图尚未挂载（ref 为空）时不抛错', () => {
    VIEW_REF.current = null;
    const { rerender } = renderActivation({ projectionKey: 'tab-a', isActive: false });
    expect(() => rerender({ projectionKey: 'tab-a', isActive: true })).not.toThrow();
  });
});
