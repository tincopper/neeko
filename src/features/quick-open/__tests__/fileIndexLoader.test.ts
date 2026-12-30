// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { readDirTreeMock } = vi.hoisted(() => ({ readDirTreeMock: vi.fn() }));

vi.mock('@/features/file/api/fileApi', () => ({ readDirTree: readDirTreeMock }));

import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import {
  clearWorkspaceFileIndexCache,
  loadProjectFileIndex,
  loadWorkspaceFileIndex,
  matchUniqueByBasename,
} from '../fileIndexLoader';

vi.mock('@/shared/store/workspaceStore', () => ({
  activeWorkspaceSession: (projectId: string) => WorkspaceSession.of(projectId as never, null),
}));

function tree() {
  return {
    nodes: [
      {
        name: 'src',
        path: 'src',
        is_dir: true,
        children: [
          { name: 'main.go', path: 'src/main.go', is_dir: false, children: [] },
          { name: 'app', path: 'src/app', is_dir: true, children: [] },
        ],
      },
      { name: 'README.md', path: 'README.md', is_dir: false, children: [] },
    ],
    truncated: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearWorkspaceFileIndexCache();
  readDirTreeMock.mockResolvedValue(tree());
});

describe('loadWorkspaceFileIndex', () => {
  it('按 workspace.key 缓存：重复调用只发一次 read_dir_tree', async () => {
    const ws = WorkspaceSession.of('p1' as never, null);
    const first = await loadWorkspaceFileIndex(ws);
    const second = await loadWorkspaceFileIndex(ws);

    expect(first).toEqual(['src/main.go', 'README.md']);
    expect(second).toEqual(first);
    expect(readDirTreeMock).toHaveBeenCalledTimes(1);
    expect(readDirTreeMock).toHaveBeenCalledWith(ws, null, 12);
  });

  it('不同 workspace（worktree 路径不同）使用各自缓存', async () => {
    const main = WorkspaceSession.of('p1' as never, null);
    const worktree = WorkspaceSession.of('p1' as never, '/repo/.wt/feat');

    await loadWorkspaceFileIndex(main);
    await loadWorkspaceFileIndex(worktree);

    expect(readDirTreeMock).toHaveBeenCalledTimes(2);
  });

  it('同 key 并发调用共享 in-flight promise', async () => {
    let resolveInvoke!: (value: unknown) => void;
    readDirTreeMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInvoke = resolve;
        }),
    );
    const ws = WorkspaceSession.of('p1' as never, null);
    const a = loadWorkspaceFileIndex(ws);
    const b = loadWorkspaceFileIndex(ws);
    resolveInvoke(tree());

    await expect(a).resolves.toEqual(['src/main.go', 'README.md']);
    await expect(b).resolves.toEqual(['src/main.go', 'README.md']);
    expect(readDirTreeMock).toHaveBeenCalledTimes(1);
  });

  it('refresh 强制重新加载并更新缓存', async () => {
    const ws = WorkspaceSession.of('p1' as never, null);
    await loadWorkspaceFileIndex(ws);
    await loadWorkspaceFileIndex(ws, { refresh: true });
    expect(readDirTreeMock).toHaveBeenCalledTimes(2);
  });

  it('读取失败返回 [] 并缓存，不清空后续 palette 语义', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    readDirTreeMock.mockRejectedValue(new Error('boom'));
    const ws = WorkspaceSession.of('p2' as never, null);

    await expect(loadWorkspaceFileIndex(ws)).resolves.toEqual([]);
    await expect(loadWorkspaceFileIndex(ws)).resolves.toEqual([]);
    expect(readDirTreeMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('loadProjectFileIndex 使用项目当前激活 workspace', async () => {
    await expect(loadProjectFileIndex('p1' as never)).resolves.toEqual([
      'src/main.go',
      'README.md',
    ]);
    expect(readDirTreeMock).toHaveBeenCalledWith(
      WorkspaceSession.of('p1' as never, null),
      null,
      12,
    );
  });
});

describe('matchUniqueByBasename', () => {
  it('唯一命中返回相对路径', () => {
    expect(matchUniqueByBasename(['src/main.java', 'src/util.java'], 'util.java')).toBe(
      'src/util.java',
    );
  });

  it('无匹配返回 null', () => {
    expect(matchUniqueByBasename(['src/main.java'], 'Foo.java')).toBeNull();
  });

  it('多个同名文件返回 null（歧义不生成链接）', () => {
    expect(matchUniqueByBasename(['src/a/Foo.java', 'src/b/Foo.java'], 'Foo.java')).toBeNull();
  });
});
