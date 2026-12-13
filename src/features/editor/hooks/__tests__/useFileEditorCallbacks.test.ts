import type { EditorView } from '@codemirror/view';
import { renderHook, act } from '@testing-library/react';
import { createElement, type ReactNode, RefObject } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { registerEditorFlush, unregisterEditorFlush } from '@/features/editor/api/editorFlush';
import { FileActionsProvider } from '@/features/editor/FileActionsContext';

import { useFileEditorCallbacks, usePreviewModeSwitch } from '../useFileEditorCallbacks';

const writeTextMock = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));

vi.mock('@/shared/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => writeTextMock,
}));

function makeView(): RefObject<EditorView | null> {
  return {
    current: {
      state: {
        selection: { main: { from: 7, to: 18, empty: false } },
        sliceDoc: (from: number, to: number) => 'hello world'.slice(from - 7, to - 7),
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试替身只覆盖被测路径
    } as any,
  };
}

const STUB_ACTIONS = {
  onFileSelect: vi.fn(async () => true),
  onFileRefresh: vi.fn(),
  onFileCloseTab: vi.fn(),
  onFileActivateTab: vi.fn(),
  onFileSave: vi.fn(async () => true),
  onFileSaveTab: vi.fn(async () => true),
  onLoadFileTree: vi.fn(),
  onExpandDir: vi.fn(async () => {}),
};

function renderCallbacks(editorViewRef: RefObject<EditorView | null>) {
  return renderHook(() => useFileEditorCallbacks({ editorViewRef }), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(FileActionsProvider, { value: STUB_ACTIONS }, children),
  });
}

describe('useFileEditorCallbacks — 选中文本复制（单一真值：view.state）', () => {
  beforeEach(() => {
    writeTextMock.mockClear();
  });

  it('复制当前选区文本到剪贴板', () => {
    const { result } = renderCallbacks(makeView());

    act(() => {
      result.current.handleCopySelection();
    });

    expect(writeTextMock).toHaveBeenCalledWith('hello world');
  });

  it('无编辑器视图时不调用复制', () => {
    const { result } = renderCallbacks({ current: null });

    act(() => {
      result.current.handleCopySelection();
    });

    expect(writeTextMock).not.toHaveBeenCalled();
  });

  it('空选区（from === to）不调用复制', () => {
    const editorViewRef: RefObject<EditorView | null> = {
      current: {
        state: {
          selection: { main: { from: 3, to: 3, empty: true } },
          sliceDoc: vi.fn(),
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试替身只覆盖被测路径
      } as any,
    };
    const { result } = renderCallbacks(editorViewRef);

    act(() => {
      result.current.handleCopySelection();
    });

    expect(writeTextMock).not.toHaveBeenCalled();
  });
});

describe('usePreviewModeSwitch（C2：预览消费回写快照）', () => {
  it('togglePreview 先回写视图再切模式（顺序不可颠倒）', () => {
    const owner = {};
    const order: string[] = [];
    registerEditorFlush(owner, () => order.push('flush'));
    const setPreviewMode = vi.fn(() => order.push('set'));

    try {
      const { result } = renderHook(() =>
        usePreviewModeSwitch({
          editorViewRef: { current: owner as unknown as EditorView },
          setPreviewMode,
        }),
      );

      act(() => {
        result.current.togglePreview();
      });

      expect(order).toEqual(['flush', 'set']);
    } finally {
      unregisterEditorFlush(owner);
    }
  });

  it('setViewMode 同样先回写；无视图时不抛错', () => {
    const setPreviewMode = vi.fn();
    const { result } = renderHook(() =>
      usePreviewModeSwitch({ editorViewRef: { current: null }, setPreviewMode }),
    );

    act(() => {
      result.current.setViewMode('translate');
    });

    expect(setPreviewMode).toHaveBeenCalledWith('translate');
  });

  it('组字中切预览：等待最终提交后才切模式，且只切一次', async () => {
    const owner = {};
    const order: string[] = [];
    let settle: () => void = () => {};
    registerEditorFlush(
      owner,
      () => order.push('flush'),
      () =>
        new Promise<'settled'>((resolve) => {
          settle = () => resolve('settled');
        }),
      () => true,
    );
    const setPreviewMode = vi.fn(() => order.push('set'));

    try {
      const { result } = renderHook(() =>
        usePreviewModeSwitch({
          editorViewRef: { current: owner as unknown as EditorView },
          setPreviewMode,
        }),
      );

      act(() => {
        result.current.togglePreview();
      });
      // 组字未结束：切换必须挂起。
      expect(order).toEqual(['flush']);
      expect(setPreviewMode).not.toHaveBeenCalled();

      settle();
      await act(async () => {
        await Promise.resolve();
      });

      expect(order).toEqual(['flush', 'flush', 'set']);
      expect(setPreviewMode).toHaveBeenCalledTimes(1);
    } finally {
      unregisterEditorFlush(owner);
    }
  });
});
