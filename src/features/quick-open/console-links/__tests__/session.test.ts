// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { ConsoleLinkSpan } from '@/shared/utils/console-links/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

const {
  openProjectFileMock,
  openExternalReadOnlyFileMock,
  revealInFileManagerMock,
  readDirTreeMock,
  readFileStatMock,
  probeExternalFileMock,
} = vi.hoisted(() => ({
  openProjectFileMock: vi.fn(),
  openExternalReadOnlyFileMock: vi.fn(),
  revealInFileManagerMock: vi.fn(),
  readDirTreeMock: vi.fn(),
  readFileStatMock: vi.fn(),
  probeExternalFileMock: vi.fn(),
}));

vi.mock('../../openFile', () => ({
  openProjectFile: openProjectFileMock,
  openExternalReadOnlyFile: openExternalReadOnlyFileMock,
}));

vi.mock('@/features/file/api/fileApi', () => ({
  readDirTree: readDirTreeMock,
  revealInFileManager: revealInFileManagerMock,
  probeExternalFile: probeExternalFileMock,
}));

vi.mock('@/shared/api/fileBytes', () => ({
  readFileStat: readFileStatMock,
}));

import { clearWorkspaceFileIndexCache } from '../../fileIndexLoader';
import { createConsoleLinkSession } from '../session';

function span(overrides: Partial<ConsoleLinkSpan> & { path: string }): ConsoleLinkSpan {
  const path = overrides.path;
  return {
    start: 0,
    end: path.length,
    text: path,
    line: undefined,
    column: undefined,
    ruleId: 'generic-path-no-suffix',
    ...overrides,
  };
}

function tree(paths: string[]) {
  return {
    nodes: paths.map((p) => ({ name: p, path: p, is_dir: false, children: [] })),
    truncated: false,
  };
}

const existingFiles = new Set<string>();

beforeEach(() => {
  vi.clearAllMocks();
  clearWorkspaceFileIndexCache();
  existingFiles.clear();
  useWorkspaceStore.setState({ byProject: {}, activeTeam: null });
  useWorkspaceStore.getState().setActiveWorkspace('p1' as never, null);
  openProjectFileMock.mockResolvedValue(undefined);
  openExternalReadOnlyFileMock.mockResolvedValue(undefined);
  revealInFileManagerMock.mockResolvedValue(undefined);
  probeExternalFileMock.mockResolvedValue(false);
  readDirTreeMock.mockResolvedValue({
    nodes: [
      {
        name: 'src',
        path: 'src',
        is_dir: true,
        children: [
          { name: 'Foo.java', path: 'src/Foo.java', is_dir: false, children: [] },
          { name: 'a', path: 'src/a', is_dir: true, children: [] },
        ],
      },
    ],
    truncated: false,
  });
  readFileStatMock.mockImplementation(async (_workspace: unknown, filePath: string) => {
    if (!existingFiles.has(filePath)) throw new Error(`not found: ${filePath}`);
    return { size: 1, mtimeMs: 0 };
  });
});

describe('createConsoleLinkSession — resolve', () => {
  it('相对路径 → workspace 相对 filePath + canonical absolutePath + 行列', async () => {
    existingFiles.add('src/main.rs');
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    const resolved = await session.resolve(
      span({ path: 'src/main.rs', line: 10, column: 2, ruleId: 'generic-suffix-colon' }),
    );

    expect(resolved).toEqual({
      filePath: 'src/main.rs',
      absolutePath: '/repo/src/main.rs',
      line: 10,
      column: 2,
    });
    expect(readFileStatMock).toHaveBeenCalledWith(
      WorkspaceSession.of('p1' as never, null),
      'src/main.rs',
    );
    expect(readFileStatMock).toHaveBeenCalledTimes(1);
  });

  it('工作区内绝对路径 → 归一到 workspace 相对路径校验', async () => {
    existingFiles.add('src/app.ts');
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    const resolved = await session.resolve(span({ path: '/repo/src/app.ts' }));

    expect(resolved).toEqual({
      filePath: 'src/app.ts',
      absolutePath: '/repo/src/app.ts',
      line: undefined,
      column: undefined,
    });
  });

  it('工作区外绝对路径且外部探测为文件 → 只读链接（不查工作区 stat）', async () => {
    probeExternalFileMock.mockResolvedValue(true);
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    const resolved = await session.resolve(span({ path: '/opt/homebrew/x/testing.go', line: 21 }));

    expect(resolved).toEqual({
      filePath: '/opt/homebrew/x/testing.go',
      absolutePath: '/opt/homebrew/x/testing.go',
      line: 21,
      column: undefined,
      readOnly: true,
    });
    expect(probeExternalFileMock).toHaveBeenCalledWith(
      WorkspaceSession.of('p1' as never, null),
      '/opt/homebrew/x/testing.go',
    );
    expect(readFileStatMock).not.toHaveBeenCalled();
  });

  it('工作区外绝对路径探测失败（不存在/目录） → null', async () => {
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    const resolved = await session.resolve(span({ path: '/opt/homebrew/x/missing.go', line: 21 }));

    expect(resolved).toBeNull();
    expect(probeExternalFileMock).toHaveBeenCalledTimes(1);
    expect(readFileStatMock).not.toHaveBeenCalled();
  });

  it('不存在的文件 → null', async () => {
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    const resolved = await session.resolve(span({ path: 'src/missing.ts', line: 1 }));

    expect(resolved).toBeNull();
  });

  it('裸文件名唯一匹配 → 解析为工作区相对路径', async () => {
    existingFiles.add('src/Foo.java');
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    const resolved = await session.resolve(span({ path: 'Foo.java', line: 21 }));

    expect(resolved).toEqual({
      filePath: 'src/Foo.java',
      absolutePath: '/repo/src/Foo.java',
      line: 21,
      column: undefined,
    });
    expect(readDirTreeMock).toHaveBeenCalledTimes(1);
  });

  it('裸文件名无匹配 / 同名多义 / 无行号 → null', async () => {
    existingFiles.add('src/Foo.java');
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    await expect(session.resolve(span({ path: 'Bar.java', line: 1 }))).resolves.toBeNull();
    await expect(session.resolve(span({ path: 'Foo.java' }))).resolves.toBeNull();

    readDirTreeMock.mockResolvedValueOnce(tree(['a/Foo.java', 'b/Foo.java']));
    clearWorkspaceFileIndexCache();
    const ambiguous = createConsoleLinkSession({
      projectId: 'p1' as never,
      projectPath: '/repo',
    });
    await expect(ambiguous.resolve(span({ path: 'Foo.java', line: 1 }))).resolves.toBeNull();
  });

  it('worktree 激活时使用当前单元根与地址', async () => {
    useWorkspaceStore.getState().setActiveWorkspace('p1' as never, '/wt');
    existingFiles.add('src/a.ts');
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    const resolved = await session.resolve(span({ path: 'src/a.ts', line: 3 }));

    expect(resolved).toEqual({
      filePath: 'src/a.ts',
      absolutePath: '/wt/src/a.ts',
      line: 3,
      column: undefined,
    });
    expect(readFileStatMock).toHaveBeenCalledWith(
      WorkspaceSession.of('p1' as never, '/wt'),
      'src/a.ts',
    );
  });

  it('同一候选重复 resolve 命中缓存（只发一次 read_file_stat）', async () => {
    existingFiles.add('src/main.rs');
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });
    const s = span({ path: 'src/main.rs', line: 10 });

    const first = await session.resolve(s);
    const second = await session.resolve(s);

    expect(second).toEqual(first);
    expect(readFileStatMock).toHaveBeenCalledTimes(1);
  });
});

describe('createConsoleLinkSession — activate / reveal', () => {
  it('有行号 activate → 透传 line/column 给 openProjectFile', async () => {
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    await session.activate({
      filePath: 'src/main.rs',
      absolutePath: '/repo/src/main.rs',
      line: 10,
      column: 2,
    });

    expect(openProjectFileMock).toHaveBeenCalledWith({
      projectId: 'p1',
      filePath: 'src/main.rs',
      line: 10,
      column: 2,
    });
  });

  it('无行号 activate → 不传 line/column（openProjectFile 默认打开文件）', async () => {
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    await session.activate({ filePath: 'src/a.ts', absolutePath: '/repo/src/a.ts' });

    expect(openProjectFileMock).toHaveBeenCalledWith({
      projectId: 'p1',
      filePath: 'src/a.ts',
      line: undefined,
      column: undefined,
    });
  });

  it('外部只读链接 activate → openExternalReadOnlyFile（不进 openProjectFile）', async () => {
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    await session.activate({
      filePath: '/opt/homebrew/go/src/testing/testing.go',
      absolutePath: '/opt/homebrew/go/src/testing/testing.go',
      line: 1974,
      readOnly: true,
    });

    expect(openExternalReadOnlyFileMock).toHaveBeenCalledWith({
      projectId: 'p1',
      filePath: '/opt/homebrew/go/src/testing/testing.go',
      line: 1974,
      column: undefined,
    });
    expect(openProjectFileMock).not.toHaveBeenCalled();
  });

  it('reveal → 调 revealInFileManager(absolutePath)', () => {
    const session = createConsoleLinkSession({ projectId: 'p1' as never, projectPath: '/repo' });

    session.reveal?.({ filePath: 'src/main.rs', absolutePath: '/repo/src/main.rs' });

    expect(revealInFileManagerMock).toHaveBeenCalledWith('/repo/src/main.rs');
  });
});
