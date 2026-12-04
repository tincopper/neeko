/**
 * C1：`FileEditorView` 的 `callbacks` prop 必须引用稳定。
 *
 * 背景：`FileEditor` 曾以内联字面量构造 callbacks，导致 `FileEditorView` 的 `React.memo`
 * 每次父级渲染都失效（props 引用必然不同），编辑器视图随 toolbar / 保存状态等无关变化
 * 重渲。契约：输入不变 ⇒ 同一引用；影响渲染的输入（如 canOpenInBrowser）变化 ⇒ 新引用。
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useFileEditorViewCallbacks } from '@/features/editor/hooks/useFileEditorCallbacks';

function params(overrides: Partial<Parameters<typeof useFileEditorViewCallbacks>[0]> = {}) {
  return {
    onTogglePreview: vi.fn(),
    onSetViewMode: vi.fn(),
    onOpenInBrowser: vi.fn(),
    onOpenInSystemBrowser: vi.fn(),
    canOpenInBrowser: true,
    onOpenSearch: vi.fn(),
    onInternalLinkClick: vi.fn(),
    ...overrides,
  };
}

describe('useFileEditorViewCallbacks（C1）', () => {
  it('相同输入重渲染 ⇒ callbacks 引用不变', () => {
    const p = params();
    const { result, rerender } = renderHook(() => useFileEditorViewCallbacks(p));
    const first = result.current;

    rerender();
    rerender();

    expect(result.current).toBe(first);
  });

  it('canOpenInBrowser 变化 ⇒ callbacks 引用更新', () => {
    const p = params();
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useFileEditorViewCallbacks>[0]) =>
        useFileEditorViewCallbacks(props),
      { initialProps: p },
    );
    const first = result.current;

    rerender({ ...p, canOpenInBrowser: false });

    expect(result.current).not.toBe(first);
    expect(result.current.canOpenInBrowser).toBe(false);
  });
});
