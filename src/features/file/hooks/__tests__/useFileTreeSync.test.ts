import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readDirTree } from '@/features/file/api/fileApi';
import { useFileStore } from '@/features/file/store';
import { FILE_TREE_CHANGED_EVENT } from '@/shared/events';
import { activeWorkspaceKeyOf } from '@/shared/store/workspaceStore';
import type { FileNode } from '@/shared/types';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import { flushMicrotasks } from '@/testing/async';
import { createDirNode as dirNode, createFileNode as fileNode } from '@/testing/factories';

import { useFileTreeSync, type UseFileTreeSyncOptions } from '../useFileTreeSync';

// 注册竞态模拟：tauri 注入脚本 `unregisterListener` 读 `listeners[eventId].handlerId`
// 时该条目尚未由 listen_js_script eval 填充 → 同步抛错（async _unlisten reject）。
// 错误串与 safeUnlisten.test.ts 记录的线上报错逐字一致。
const RACE_ERROR = new Error(
  "undefined is not an object (evaluating 'listeners[eventId].handlerId')",
);

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(),
}));

vi.mock('@/features/file/api/fileApi', () => ({
  readDirTree: vi.fn(() => Promise.resolve({ nodes: [], truncated: false })),
}));

vi.mock('@/shared/utils/errorReporting', () => ({
  reportFrontendError: vi.fn(),
}));

const listenMock = vi.mocked(listen);
const reportMock = vi.mocked(reportFrontendError);

/** 首次调用以注册竞态错误 reject（unlisten 早于事件表填充），重试成功。 */
function makeRaceUnlisten() {
  let calls = 0;
  const fn = vi.fn(() => {
    calls += 1;
    if (calls === 1) return Promise.reject(RACE_ERROR);
    return Promise.resolve();
  });
  return fn;
}

function makeOptions(overrides: Partial<UseFileTreeSyncOptions> = {}): UseFileTreeSyncOptions {
  return {
    project: { id: 'p1', type: 'Local' } as UseFileTreeSyncOptions['project'],
    activeProjectId: 'p1',
    fileRootPath: '/tmp/proj',
    isActive: true,
    ...overrides,
  };
}

describe('useFileTreeSync — file-tree-changed 订阅注销竞态', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('项目切换重订阅时清理旧监听命中注册竞态 → 重试补执行 Rust 侧注销，不上报 toast', async () => {
    // 接管时钟：注销链（微任务 then → unlisten reject → 微任务 catch → setTimeout(0) 重试）
    // 由用例显式推进，不在真实时间上等结果。
    vi.useFakeTimers();

    // 第一个项目的订阅：其 unlisten 在清理时命中竞态（首次 reject，重试成功）
    const raceUnlisten = makeRaceUnlisten();
    // 第二个项目的订阅：正常注销
    const plainUnlisten = vi.fn(() => Promise.resolve());
    listenMock
      .mockReturnValueOnce(Promise.resolve(raceUnlisten))
      .mockReturnValueOnce(Promise.resolve(plainUnlisten));

    const { rerender } = renderHook((props: UseFileTreeSyncOptions) => useFileTreeSync(props), {
      initialProps: makeOptions(),
    });

    // 模拟项目切换：activeProjectId 变化 → effect 重跑 → 清理第一个订阅
    rerender(makeOptions({ project: { id: 'p2', type: 'Local' } as never, activeProjectId: 'p2' }));

    // 契约 1：Rust 侧注销最终补执行（首次 reject 不容忍丢失 → 监听泄漏）
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(raceUnlisten).toHaveBeenCalledTimes(2);
    // 契约 2：重试成功 → 不触发用户可见 toast（reportFrontendError）
    expect(reportMock).not.toHaveBeenCalled();
  });
});

describe('useFileTreeSync — 首次加载三端同源（不再按 Local / WSL-Remote 分流）', () => {
  const readDirTreeMock = vi.mocked(readDirTree);

  beforeEach(() => {
    vi.clearAllMocks();
    useFileStore.getState().reset();
    readDirTreeMock.mockResolvedValue({ nodes: [], truncated: false });
    // clearAllMocks 会清掉上一个 describe 里 listen 的 mockReturnValue → 重新给出
    // 一个可注销的 unlisten，否则清理阶段 `unlistenPromise.then` 会读到 undefined。
    listenMock.mockReturnValue(Promise.resolve(vi.fn(() => Promise.resolve())));
  });

  const renderSync = (overrides: Partial<UseFileTreeSyncOptions> = {}) =>
    renderHook((p: UseFileTreeSyncOptions) => useFileTreeSync(p), {
      initialProps: makeOptions(overrides),
    });

  it('Local：首次加载直接写 store，不经 context 的 onLoadFileTree', async () => {
    const onLoadFileTree = vi.fn();
    renderSync({ onLoadFileTree });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(useFileStore.getState().owner).toBe('p1:/tmp/proj');
    // 首次加载统一走 store.loadDir：context 通道不再承担加载职责
    expect(onLoadFileTree).not.toHaveBeenCalled();
    expect(readDirTreeMock).toHaveBeenCalled();
  });

  it('WSL/Remote：同一路径写 store（与 Local 无分支差异）', async () => {
    const onLoadFileTree = vi.fn();
    renderSync({
      onLoadFileTree,
      project: { id: 'p1', type: 'Wsl' } as UseFileTreeSyncOptions['project'],
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(useFileStore.getState().owner).toBe('p1:/tmp/proj');
    expect(onLoadFileTree).not.toHaveBeenCalled();
    expect(readDirTreeMock).toHaveBeenCalled();
  });

  it('手动刷新：三端一致地走 store.refreshTree（不再分流到 onFileRefresh）', async () => {
    const onFileRefresh = vi.fn();
    const { result } = renderSync({ onFileRefresh });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(useFileStore.getState().owner).toBe('p1:/tmp/proj');
    readDirTreeMock.mockClear();

    await act(async () => {
      result.current.handleRefresh();
    });

    expect(onFileRefresh).not.toHaveBeenCalled();
    expect(readDirTreeMock).toHaveBeenCalled();
  });
});

describe('useFileTreeSync — 非 Files 模块变更的刷新收敛', () => {
  type FocusCallback = (event: { payload: boolean }) => void;
  type TreeListener = (event: {
    payload: { project_id: string; workspace_key: string; dirs: string[] };
  }) => void;

  let listeners: Record<string, (...args: never[]) => void>;
  let focusCallbacks: FocusCallback[];
  const readDirTreeMock = vi.mocked(readDirTree);

  beforeEach(() => {
    vi.clearAllMocks();
    useFileStore.getState().reset();
    listeners = {};
    focusCallbacks = [];
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { metadata: {} };
    vi.mocked(getCurrentWindow).mockReturnValue({
      onFocusChanged: vi.fn((cb: FocusCallback) => {
        focusCallbacks.push(cb);
        return Promise.resolve(vi.fn());
      }),
    } as never);
    listenMock.mockImplementation((event, cb) => {
      listeners[event as string] = cb as (...args: never[]) => void;
      return Promise.resolve(vi.fn(() => Promise.resolve()));
    });
    readDirTreeMock.mockResolvedValue({ nodes: [], truncated: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('project 对象引用变化（同 id/type/root）不注销重订阅 file-tree-changed', async () => {
    const { rerender } = renderHook((p: UseFileTreeSyncOptions) => useFileTreeSync(p), {
      initialProps: makeOptions({ project: { id: 'p1', type: 'Local', name: 'A' } as never }),
    });
    await act(async () => {
      await flushMicrotasks();
    });

    const countTreeListen = () =>
      listenMock.mock.calls.filter(([e]) => e === FILE_TREE_CHANGED_EVENT).length;
    expect(countTreeListen()).toBe(1);

    // 模拟切分支 / git_info 刷新导致 activeProject → toLocalView 产生新 project 引用
    rerender(
      makeOptions({
        project: {
          id: 'p1',
          type: 'Local',
          name: 'A',
          git_info: { current_branch: 'b2' },
        } as never,
      }),
    );
    await act(async () => {
      await flushMicrotasks();
    });

    expect(countTreeListen()).toBe(1);
  });

  it('从其他模块切回 Files（isActive false→true）时静默刷新根与已加载目录缓存', async () => {
    let srcFiles: FileNode[] = [fileNode('old.ts', 'src/old.ts')];
    readDirTreeMock.mockImplementation(async (_ws, subPath) => ({
      nodes: subPath === 'src' ? srcFiles : [dirNode('src', 'src', srcFiles)],
      truncated: false,
    }));

    const { rerender } = renderHook((p: UseFileTreeSyncOptions) => useFileTreeSync(p), {
      initialProps: makeOptions({ isActive: true }),
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('old.ts', 'src/old.ts')]);

    // 切到 Git 等其他模块（同 zone 内 Files 隐藏）
    rerender(makeOptions({ isActive: false }));
    await act(async () => {
      await flushMicrotasks();
    });

    // 外部期间文件被替换
    srcFiles = [fileNode('added-outside.ts', 'src/added-outside.ts')];

    // 切回 Files
    rerender(makeOptions({ isActive: true }));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(useFileStore.getState().dirs['src']).toEqual([
      fileNode('added-outside.ts', 'src/added-outside.ts'),
    ]);
  });

  it('窗口重新聚焦时静默刷新当前已加载文件树', async () => {
    let srcFiles: FileNode[] = [fileNode('old.ts', 'src/old.ts')];
    readDirTreeMock.mockImplementation(async (_ws, subPath) => ({
      nodes: subPath === 'src' ? srcFiles : [dirNode('src', 'src', srcFiles)],
      truncated: false,
    }));

    renderHook((p: UseFileTreeSyncOptions) => useFileTreeSync(p), {
      initialProps: makeOptions({ isActive: true }),
    });
    await act(async () => {
      await flushMicrotasks();
    });

    // 应用失焦期间在外部终端 / Finder 新增文件
    srcFiles = [fileNode('from-external.ts', 'src/from-external.ts')];

    vi.useFakeTimers();
    expect(focusCallbacks.length).toBeGreaterThan(0);
    await act(async () => {
      for (const cb of focusCallbacks) cb({ payload: true });
      await vi.advanceTimersByTimeAsync(2000);
      await flushMicrotasks();
    });

    expect(useFileStore.getState().dirs['src']).toEqual([
      fileNode('from-external.ts', 'src/from-external.ts'),
    ]);
  });

  it('本单元 file-tree-changed 静默重载命中目录；其他单元事件忽略', async () => {
    let srcFiles: FileNode[] = [fileNode('a.ts', 'src/a.ts')];
    readDirTreeMock.mockImplementation(async (_ws, subPath) => ({
      nodes: subPath === 'src' ? srcFiles : [dirNode('src', 'src', srcFiles)],
      truncated: false,
    }));

    renderHook((p: UseFileTreeSyncOptions) => useFileTreeSync(p), {
      initialProps: makeOptions({ isActive: true }),
    });
    await act(async () => {
      await flushMicrotasks();
    });

    const emitTreeChanged = (workspaceKey: string) => {
      const handler = listeners[FILE_TREE_CHANGED_EVENT] as unknown as TreeListener | undefined;
      expect(handler).toBeDefined();
      handler?.({
        payload: { project_id: 'p1', workspace_key: workspaceKey, dirs: ['src'] },
      });
    };
    const workspaceKey = activeWorkspaceKeyOf('p1');
    expect(workspaceKey).toBeTruthy();

    srcFiles = [fileNode('b.ts', 'src/b.ts')];
    await act(async () => {
      emitTreeChanged('other-unit-key');
      await flushMicrotasks();
    });
    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);

    await act(async () => {
      emitTreeChanged(workspaceKey as string);
      await flushMicrotasks();
    });
    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('b.ts', 'src/b.ts')]);
  });
});
