import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { findFileTabByPath } from '@/shared/utils/fileTabIdentity';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

const { readFileContentMock } = vi.hoisted(() => ({
  readFileContentMock: vi.fn(),
}));

vi.mock('@/features/file/api/fileApi', () => ({
  readFileContent: readFileContentMock,
  writeFileContent: vi.fn(),
}));

vi.mock('@/features/action-menu/store/saveAsStore', () => ({
  useSaveAsStore: { getState: () => ({ requestSaveAs: vi.fn() }) },
}));

import { useFileViewTabOps } from '../useFileViewTabOps';

const WT = WorkspaceSession.of('p1', '/wt');
const MAIN = WorkspaceSession.of('p1', null);

function renderOps(ws: WorkspaceSession) {
  return renderHook(() =>
    useFileViewTabOps({
      tabKeyRef: { current: ws.key as string | null },
      workspaceRef: { current: ws },
      setError: vi.fn(),
    }),
  );
}

function tabsOf(ws: WorkspaceSession) {
  return useEditorStore.getState().tabs[ws.key]?.tabs ?? [];
}

describe('useFileViewTabOps.openFile — FilesPanel 链路 canonical 化', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
    useProjectStore.setState({
      projects: [{ id: 'p1', name: 'p1', path: '/repo' } as never],
      activeProjectId: 'p1',
    });
    readFileContentMock.mockImplementation(async (_ws: unknown, p: string) => ({
      path: p,
      content: 'x',
      size: 1,
      is_binary: false,
    }));
  });

  it('worktree 激活：身份基准与读取地址同取 worktree 根，tab 存 canonical 绝对路径', async () => {
    const { result } = renderOps(WT);

    await act(async () => {
      await result.current.openFile('src/a.ts');
    });

    const tabs = tabsOf(WT);
    expect(tabs).toHaveLength(1);
    // 稳定 tab 实例 id：opaque、不编码文件路径（Rename 时 id 不变）
    expect(tabs[0].id).toMatch(/^file-tab:/);
    expect(tabs[0].id).not.toContain('/wt/src/a.ts');
    expect(tabs[0].data.kind === 'file' && tabs[0].data.filePath).toBe('/wt/src/a.ts');
    // 读取走 worktree 地址（FilesPanel 链路的既有语义）
    expect(readFileContentMock).toHaveBeenCalledWith(
      { projectId: 'p1', worktreePath: '/wt' },
      '/wt/src/a.ts',
    );
  });

  it('无 worktree：root=项目路径，相对路径拼项目根 canonical', async () => {
    const { result } = renderOps(MAIN);

    await act(async () => {
      await result.current.openFile('src/a.ts');
    });

    const tabs = tabsOf(MAIN);
    expect(tabs[0].id).toMatch(/^file-tab:/);
    expect(tabs[0].data.kind === 'file' && tabs[0].data.filePath).toBe('/repo/src/a.ts');
  });

  it('已打开（canonical 身份命中）→ 激活既有 tab', async () => {
    const { result } = renderOps(WT);
    await act(async () => {
      await result.current.openFile('src/a.ts');
    });
    await act(async () => {
      await result.current.openFile('src/a.ts');
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(tabsOf(WT)).toHaveLength(1);
  });

  /**
   * 去重判据是 **FileRef 身份**，不是路径编码的 tab id：文件树给的可能是
   * `src/a.ts`（相对）或 `/wt/src/a.ts`（绝对），两者是同一文件 —— 必须命中同一个 tab。
   * 旧实现按 `${tabKey}:${filePath}` 猜 id，形态一变就开第二个 tab。
   */
  it('同一文件用不同路径形态（相对 vs 绝对）打开 → 只产生一个 file tab', async () => {
    const { result } = renderOps(WT);
    await act(async () => {
      await result.current.openFile('src/a.ts');
    });
    const firstId = tabsOf(WT)[0].id;

    await act(async () => {
      await result.current.openFile('/wt/src/a.ts');
    });

    expect(tabsOf(WT)).toHaveLength(1);
    expect(tabsOf(WT)[0].id).toBe(firstId);
    // 第二次是「已存在」路径：只重读内容，不新建（内容相同 → 无 updateTab）
    expect(readFileContentMock).toHaveBeenCalledTimes(2);
  });

  /**
   * 打开已存在的 tab 必须**沿用它的 id**：id 是布局 / React key / 视图快照的引用，
   * 重新铸造等于让布局指向一个不存在的 tab（幽灵 id）。
   */
  it('打开已存在 tab 时沿用其既有 id，不新建', async () => {
    const seeded = {
      id: 'file-tab:seeded',
      scope: { kind: 'workspace' as const, session: WT },
      title: 'a.ts',
      data: {
        kind: 'file' as const,
        filePath: '/wt/src/a.ts',
        fileName: 'a.ts',
        content: { path: '/wt/src/a.ts', content: 'x', size: 1, is_binary: false },
        isDirty: false,
      },
    };
    useEditorStore.setState({ tabs: { [WT.key]: { tabs: [seeded] } }, editorLayout: {} });

    const { result } = renderOps(WT);
    await act(async () => {
      await result.current.openFile('src/a.ts');
    });

    const tabs = tabsOf(WT);
    expect(tabs).toHaveLength(1);
    expect(tabs[0].id).toBe('file-tab:seeded');
    expect(findFileTabByPath(tabs, '/wt', 'src/a.ts')?.id).toBe('file-tab:seeded');
  });
});
