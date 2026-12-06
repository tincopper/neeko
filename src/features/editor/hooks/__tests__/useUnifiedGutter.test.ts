import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useUnifiedGutterExtension } from '../useUnifiedGutter';

const onRun = vi.fn();
const onMenuRequest = vi.fn();

describe('useUnifiedGutterExtension', () => {
  it('should_enable_single_column_for_test_files_with_context', () => {
    const { result } = renderHook(() =>
      useUnifiedGutterExtension({
        projectId: 'p1',
        absFilePath: '/p/src/a.test.ts',
        fileName: 'src/a.test.ts',
        enabled: true,
        onRun,
        onMenuRequest,
      }),
    );
    expect(result.current).toHaveLength(1);
  });

  it('should_enable_single_column_for_main_language_files', () => {
    const { result } = renderHook(() =>
      useUnifiedGutterExtension({
        projectId: 'p1',
        absFilePath: '/p/src/main.rs',
        fileName: 'src/main.rs',
        enabled: true,
        onRun,
        onMenuRequest,
      }),
    );
    // .rs 文件进列：main 运行按钮与断点共用单列。
    expect(result.current).toHaveLength(1);
  });

  it('should_skip_column_for_files_without_annotations (breakpoints moved to the line-number slot)', () => {
    const { result } = renderHook(() =>
      useUnifiedGutterExtension({
        projectId: 'p1',
        absFilePath: '/p/src/plain.ts',
        fileName: 'src/plain.ts',
        enabled: true,
        onRun,
        onMenuRequest,
      }),
    );
    // 断点已搬进行号槽（`breakpointLineNumberMarkers`，随 lineNumbers 装配），
    // 因此「非可运行文件」不再需要一条空列 —— 零列 = 零 DOM、零开销。
    expect(result.current).toHaveLength(0);
  });

  it('should_disable_without_breakpoint_context', () => {
    const { result } = renderHook(() =>
      useUnifiedGutterExtension({
        projectId: null,
        absFilePath: null,
        fileName: 'src/a.test.ts',
        enabled: true,
        onRun,
        onMenuRequest,
      }),
    );
    expect(result.current).toHaveLength(0);
  });

  it('should_skip_column_when_tab_not_editable (no run annotations to draw)', () => {
    const { result } = renderHook(() =>
      useUnifiedGutterExtension({
        projectId: 'p1',
        absFilePath: '/p/src/a.test.ts',
        fileName: 'src/a.test.ts',
        enabled: false,
        onRun,
        onMenuRequest,
      }),
    );
    // 只读 tab：本列只画 run / 状态（都需要可编辑），断点在行号槽不受影响。
    expect(result.current).toHaveLength(0);
  });

  it('should_keep_extension_stable_across_rerenders_with_same_inputs', () => {
    const { result, rerender } = renderHook(
      ({ fileName }: { fileName: string }) =>
        useUnifiedGutterExtension({
          projectId: 'p1',
          absFilePath: '/p/src/a.test.ts',
          fileName,
          enabled: true,
          onRun,
          onMenuRequest,
        }),
      { initialProps: { fileName: 'src/a.test.ts' } },
    );
    const first = result.current;
    rerender({ fileName: 'src/a.test.ts' });
    expect(result.current).toBe(first);
  });
});
