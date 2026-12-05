import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  useHierarchyCursorStore,
  type HierarchyOverlayEntry,
} from '@/features/editor/store/hierarchyCursorStore';

import { HierarchyCursorItem } from '../items/HierarchyCursorItem';

function entry(
  count: number,
  role: HierarchyOverlayEntry['role'] = 'interface',
): HierarchyOverlayEntry {
  return {
    role,
    count,
    targets: Array.from({ length: count }, (_, i) => ({
      uri: `file:///i${i}.ts`,
      line: i,
      character: 0,
      preview: '',
    })),
  };
}

describe('HierarchyCursorItem（1.4 光标行提示）', () => {
  afterEach(() => {
    // store 是模块单例：清公开切片即可（内部 activator 登记按投影键隔离，用例各用各的 key）。
    useHierarchyCursorStore.setState({ projectionKey: null, entry: null, activate: null });
  });

  it('无关系时不渲染（不出现空壳）', () => {
    render(<HierarchyCursorItem />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('计数与 gutter 的 ⤓N 逐字一致（同一份 overlay / 同一个字形函数）', () => {
    useHierarchyCursorStore.getState().setEntry('tab-1', entry(3));
    render(<HierarchyCursorItem />);
    expect(screen.getByRole('button')).toHaveTextContent('⤓3');
    expect(screen.getByRole('button').title).toBe('3 implementations');
  });

  it('反向关系显示 ⤒', () => {
    useHierarchyCursorStore.getState().setEntry('tab-1', entry(1, 'implementation'));
    render(<HierarchyCursorItem />);
    expect(screen.getByRole('button')).toHaveTextContent('⤒');
  });

  it('点击走装配层注入的执行器（与 gutter 图标同一条分流）', () => {
    const activate = vi.fn();
    const e = entry(2);
    useHierarchyCursorStore.getState().setActivate('tab-1', activate);
    useHierarchyCursorStore.getState().setEntry('tab-1', e);

    render(<HierarchyCursorItem />);
    fireEvent.click(screen.getByRole('button'));

    expect(activate).toHaveBeenCalledWith(e);
  });
});
