import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';

import type { ExternalLocateTarget, FileTreeLocateTarget } from '../../types';
import { useFilesPanelLocate } from '../useFilesPanelLocate';

const WORKSPACE_TARGET: FileTreeLocateTarget = { kind: 'workspace', path: 'src/a.ts' };
const FS_TARGET: ExternalLocateTarget = {
  kind: 'external-fs',
  path: '/usr/local/go/src/fmt/print.go',
  languageId: 'go',
};
const ARCHIVE_TARGET: ExternalLocateTarget = {
  kind: 'external-archive',
  archivePath: '/jdk/lib/src.zip',
  entryPath: 'java.base/java/lang/String.java',
  languageId: 'java',
};

type Params = Parameters<typeof useFilesPanelLocate>[0];

function makeProps(overrides: Partial<Params> = {}): Params {
  return {
    target: null,
    locateWorkspace: vi.fn(),
    locateExternal: vi.fn(),
    autoLocate: true,
    workspaceSelectedPath: 'src/ws.ts',
    externalSelectedPath: '/ext/x.go',
    ...overrides,
  };
}

describe('useFilesPanelLocate', () => {
  it('workspace 目标分派到 locateWorkspace，不触碰外部树', () => {
    const locateWorkspace = vi.fn();
    const locateExternal = vi.fn();
    const { result } = renderHook(() =>
      useFilesPanelLocate(
        makeProps({ target: WORKSPACE_TARGET, autoLocate: false, locateWorkspace, locateExternal }),
      ),
    );

    act(() => result.current.handleLocate());

    expect(locateWorkspace).toHaveBeenCalledWith('src/a.ts');
    expect(locateExternal).not.toHaveBeenCalled();
  });

  it.each([
    ['external-fs', FS_TARGET],
    ['external-archive', ARCHIVE_TARGET],
  ] as const)('%s 目标分派到 locateExternal', (_kind, target) => {
    const locateWorkspace = vi.fn();
    const locateExternal = vi.fn();
    const { result } = renderHook(() =>
      useFilesPanelLocate(
        makeProps({ target, autoLocate: false, locateWorkspace, locateExternal }),
      ),
    );

    act(() => result.current.handleLocate());

    expect(locateExternal).toHaveBeenCalledWith(target);
    expect(locateWorkspace).not.toHaveBeenCalled();
  });

  it('selectedPath 按目标域取：外部用外部选中，工作区/无目标用工作区选中', () => {
    const locateWorkspace = vi.fn();
    const locateExternal = vi.fn();
    const base = { autoLocate: false, locateWorkspace, locateExternal };
    const { result, rerender } = renderHook((props: Params) => useFilesPanelLocate(props), {
      initialProps: makeProps({ ...base, target: FS_TARGET }),
    });
    expect(result.current.selectedPath).toBe('/ext/x.go');

    rerender(makeProps({ ...base, target: WORKSPACE_TARGET }));
    expect(result.current.selectedPath).toBe('src/ws.ts');

    rerender(makeProps({ ...base, target: null }));
    expect(result.current.selectedPath).toBe('src/ws.ts');
  });

  it('自动定位按目标值签名去重：同值新对象不重复定位，换路径才再次定位', async () => {
    const locateWorkspace = vi.fn();
    const locateExternal = vi.fn();
    const base = { autoLocate: true, locateWorkspace, locateExternal };
    const { rerender } = renderHook((props: Params) => useFilesPanelLocate(props), {
      initialProps: makeProps({ ...base, target: FS_TARGET }),
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(locateExternal).toHaveBeenCalledTimes(1);
    expect(locateExternal).toHaveBeenLastCalledWith(FS_TARGET);

    // 同值新对象（对象身份变化但签名相同）→ 不重复定位
    rerender(makeProps({ ...base, target: { ...FS_TARGET } }));
    expect(locateExternal).toHaveBeenCalledTimes(1);

    // 换路径 → 再次定位
    const nextTarget = { ...FS_TARGET, path: '/usr/local/go/src/fmt/fmt.go' };
    rerender(makeProps({ ...base, target: nextTarget }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(locateExternal).toHaveBeenCalledTimes(2);
    expect(locateExternal).toHaveBeenLastCalledWith(nextTarget);
  });

  it('autoLocate=false：目标变化不自动定位，手动 handleLocate 仍分派', () => {
    const locateWorkspace = vi.fn();
    const locateExternal = vi.fn();
    const base = { autoLocate: false, locateWorkspace, locateExternal };
    const { result, rerender } = renderHook((props: Params) => useFilesPanelLocate(props), {
      initialProps: makeProps({ ...base, target: null }),
    });

    rerender(makeProps({ ...base, target: FS_TARGET }));
    expect(locateExternal).not.toHaveBeenCalled();

    act(() => result.current.handleLocate());
    expect(locateExternal).toHaveBeenCalledWith(FS_TARGET);
    expect(locateWorkspace).not.toHaveBeenCalled();
  });

  it('locateSignal 每次 handleLocate 自增（自动与手动都算）', async () => {
    const locateWorkspace = vi.fn();
    const locateExternal = vi.fn();
    const base = { autoLocate: true, locateWorkspace, locateExternal };
    const { result, rerender } = renderHook((props: Params) => useFilesPanelLocate(props), {
      initialProps: makeProps({ ...base, target: null }),
    });
    expect(result.current.locateSignal).toBe(0);

    rerender(makeProps({ ...base, target: FS_TARGET }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(locateExternal).toHaveBeenCalledTimes(1);
    expect(result.current.locateSignal).toBe(1);

    act(() => result.current.handleLocate());
    expect(result.current.locateSignal).toBe(2);

    rerender(makeProps({ ...base, target: ARCHIVE_TARGET }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(locateExternal).toHaveBeenCalledTimes(3);
    expect(result.current.locateSignal).toBe(3);
  });

  it('无目标时 handleLocate no-op 且不自增信号', () => {
    const locateWorkspace = vi.fn();
    const locateExternal = vi.fn();
    const { result } = renderHook(() =>
      useFilesPanelLocate(
        makeProps({ target: null, autoLocate: false, locateWorkspace, locateExternal }),
      ),
    );

    act(() => result.current.handleLocate());

    expect(result.current.locateSignal).toBe(0);
    expect(locateWorkspace).not.toHaveBeenCalled();
    expect(locateExternal).not.toHaveBeenCalled();
  });
});
