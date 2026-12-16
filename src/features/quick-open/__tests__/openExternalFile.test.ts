// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

const { readExternalFileContentMock, langExtMock } = vi.hoisted(() => ({
  readExternalFileContentMock: vi.fn(),
  langExtMock: vi.fn(),
}));

vi.mock('@/features/file/api/fileApi', () => ({
  readFileContent: vi.fn(),
  readExternalFileContent: readExternalFileContentMock,
}));

vi.mock('@/shared/utils/codemirror', () => ({
  getLanguageExtension: langExtMock,
}));

import { openExternalReadOnlyFile } from '../openFile';

const EXTERNAL = '/opt/homebrew/Cellar/go/1.26.4/libexec/src/testing/testing.go';

beforeEach(() => {
  vi.clearAllMocks();
  langExtMock.mockResolvedValue(null);
  useEditorStore.setState({ tabs: {}, editorLayout: {}, navigateGoal: null });
  useProjectStore.setState({
    projects: [{ id: 'p1', name: 'p1', path: '/repo' } as never],
    activeProjectId: 'p1',
  });
  useWorkspaceStore.setState({ byProject: {} });
  useWorkspaceStore.getState().setActiveWorkspace('p1' as never, null);
  readExternalFileContentMock.mockImplementation(async (_ws: unknown, p: string) => ({
    path: p,
    content: 'package testing\n',
    size: 16,
    is_binary: false,
  }));
});

describe('openExternalReadOnlyFile — 外部文件只读 tab', () => {
  it('打开只读 tab（canonical 绝对路径）+ navigateGoal 定位行列', async () => {
    await openExternalReadOnlyFile({
      projectId: 'p1' as never,
      filePath: EXTERNAL,
      line: 1974,
      column: 3,
    });

    const tabKey = WorkspaceSession.of('p1' as never, null).key;
    const space = useEditorStore.getState().tabs[tabKey];
    expect(space.tabs).toHaveLength(1);
    expect(space.tabs[0].id).toMatch(/^file-tab:/);
    expect(space.tabs[0].title).toBe('testing.go');
    expect(space.tabs[0].data).toMatchObject({
      kind: 'file',
      filePath: EXTERNAL,
      readOnly: true,
      isDirty: false,
    });
    expect(useEditorStore.getState().navigateGoal).toMatchObject({
      tabKey,
      tabId: space.tabs[0].id,
      line: 1974,
      col: 3,
    });
    expect(readExternalFileContentMock).toHaveBeenCalledWith(
      WorkspaceSession.of('p1' as never, null),
      EXTERNAL,
    );
  });

  it('无行号 → 默认定位到(line=1, col=0)（与 openProjectFile 一致）', async () => {
    await openExternalReadOnlyFile({ projectId: 'p1' as never, filePath: EXTERNAL });

    const tabKey = WorkspaceSession.of('p1' as never, null).key;
    const tab = useEditorStore.getState().tabs[tabKey].tabs[0];
    expect(useEditorStore.getState().navigateGoal).toMatchObject({
      tabKey,
      tabId: tab.id,
      line: 1,
      col: 0,
    });
  });

  it('已打开的外部文件 tab → 复用并更新 navigateGoal，不重复读取', async () => {
    await openExternalReadOnlyFile({ projectId: 'p1' as never, filePath: EXTERNAL, line: 1 });
    const tabKey = WorkspaceSession.of('p1' as never, null).key;
    const firstId = useEditorStore.getState().tabs[tabKey].tabs[0].id;

    await openExternalReadOnlyFile({ projectId: 'p1' as never, filePath: EXTERNAL, line: 21 });

    const space = useEditorStore.getState().tabs[tabKey];
    expect(space.tabs).toHaveLength(1);
    expect(space.tabs[0].id).toBe(firstId);
    expect(readExternalFileContentMock).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().navigateGoal).toMatchObject({
      tabKey,
      tabId: firstId,
      line: 21,
    });
  });

  it('JDK 缓存路径：tab 身份走 jdt:/，读取地址仍为真实文件绝对路径', async () => {
    const cachePath = '/home/u/.neeko/java-src-cache/jdk-src-21/java.base/java/io/PrintStream.java';
    await openExternalReadOnlyFile({ projectId: 'p1' as never, filePath: cachePath, line: 3 });

    const tabKey = WorkspaceSession.of('p1' as never, null).key;
    const tab = useEditorStore.getState().tabs[tabKey].tabs[0];
    expect(tab.data).toMatchObject({
      kind: 'file',
      filePath: 'jdt:/java.base/java/io/PrintStream.java',
      readOnly: true,
    });
    expect(readExternalFileContentMock).toHaveBeenCalledWith(
      WorkspaceSession.of('p1' as never, null),
      cachePath,
    );
  });

  it('worktree 激活时落 worktree 键空间，读取地址携带 worktree workspace', async () => {
    useWorkspaceStore.getState().setActiveWorkspace('p1' as never, '/wt');
    await openExternalReadOnlyFile({ projectId: 'p1' as never, filePath: EXTERNAL, line: 2 });

    const wtKey = WorkspaceSession.of('p1' as never, '/wt').key;
    const space = useEditorStore.getState().tabs[wtKey];
    expect(space?.tabs).toHaveLength(1);
    expect(space.tabs[0].data).toMatchObject({ readOnly: true, filePath: EXTERNAL });
    expect(space.tabs[0].scope).toEqual({
      kind: 'workspace',
      session: WorkspaceSession.of('p1' as never, '/wt'),
    });
    expect(readExternalFileContentMock).toHaveBeenCalledWith(
      WorkspaceSession.of('p1' as never, '/wt'),
      EXTERNAL,
    );
    expect(
      useEditorStore.getState().tabs[WorkspaceSession.of('p1' as never, null).key],
    ).toBeUndefined();
  });
});
