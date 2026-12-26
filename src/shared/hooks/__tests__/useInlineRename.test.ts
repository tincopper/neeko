import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useInlineRename } from '../useInlineRename';

describe('useInlineRename —— 行内改名的草稿状态机', () => {
  it('初值不在编辑态；start 把草稿置为当前名字', () => {
    const { result } = renderHook(() => useInlineRename('refactor', vi.fn()));

    expect(result.current.draft).toBeNull();
    act(() => result.current.start());
    expect(result.current.draft).toBe('refactor');
  });

  it('cancel 放弃编辑：草稿清空且不发请求', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useInlineRename('refactor', onCommit));

    act(() => result.current.start());
    act(() => result.current.setDraft('typed but abandoned'));
    act(() => result.current.cancel());

    expect(result.current.draft).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('commit 提交裁过空白的新名字，并退出编辑态', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useInlineRename('refactor', onCommit));

    act(() => result.current.start());
    act(() => result.current.setDraft('  求和小队  '));
    act(() => result.current.commit());

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('求和小队');
    expect(result.current.draft).toBeNull();
  });

  it('commit 在「没改 / 空名 / 不在编辑态」时不发请求，但仍退出编辑态', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useInlineRename('refactor', onCommit));

    // 不在编辑态：直接 return（连 setDraft 都不该碰）
    act(() => result.current.commit());
    expect(onCommit).not.toHaveBeenCalled();

    act(() => result.current.start());
    act(() => result.current.setDraft('  refactor  '));
    act(() => result.current.commit());
    expect(result.current.draft).toBeNull();

    act(() => result.current.start());
    act(() => result.current.setDraft('   '));
    act(() => result.current.commit());
    expect(result.current.draft).toBeNull();

    expect(onCommit).not.toHaveBeenCalled();
  });

  it('current 变化后 start 取的是新名字（改名成功后再进编辑态）', () => {
    const { result, rerender } = renderHook(({ current }) => useInlineRename(current, vi.fn()), {
      initialProps: { current: 'old' },
    });

    rerender({ current: 'new' });
    act(() => result.current.start());
    expect(result.current.draft).toBe('new');
  });
});
