// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

const { readFileContentMock, langExtMock } = vi.hoisted(() => ({
  readFileContentMock: vi.fn(),
  langExtMock: vi.fn(),
}));

vi.mock('@/features/file/api/fileApi', () => ({
  readFileContent: readFileContentMock,
  readExternalFileContent: vi.fn(),
}));

vi.mock('@/shared/utils/codemirror', () => ({
  getLanguageExtension: langExtMock,
}));

import { openProjectFile } from '../openFile';

describe('openProjectFile — file tab 构造 canonical 化（quick-open 链路）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    langExtMock.mockResolvedValue(null);
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
    useProjectStore.setState({
      projects: [{ id: 'p1', name: 'p1', path: '/repo' } as never],
      activeProjectId: 'p1',
    });
    useWorkspaceStore.setState({ byProject: {} });
    readFileContentMock.mockImplementation(async (_projectId: string, p: string) => ({
      path: p,
      content: 'x',
      size: 1,
      is_binary: false,
    }));
  });

  it('相对路径 → tab 存 canonical 绝对路径（root=项目根），id 为稳定实例身份', async () => {
    await openProjectFile({ projectId: 'p1', filePath: 'src/a.ts' });

    const space = useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key];
    expect(space.tabs).toHaveLength(1);
    // tab.id 是 opaque 的稳定实例身份，不编码文件路径（Rename 时不变）
    expect(space.tabs[0].id).toMatch(/^file-tab:/);
    expect(space.tabs[0].id).not.toContain('/repo/src/a.ts');
    expect(space.tabs[0].data.kind === 'file' && space.tabs[0].data.filePath).toBe(
      '/repo/src/a.ts',
    );
  });

  it('已打开（按 canonical 身份）→ 激活既有 tab，不重复开且沿用同一 id', async () => {
    await openProjectFile({ projectId: 'p1', filePath: 'src/a.ts' });
    const firstId = useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key].tabs[0].id;
    await openProjectFile({ projectId: 'p1', filePath: 'src/a.ts' });
    // 相对 vs 绝对形态是同一文件（FileRef 归一），仍只一个 tab
    await openProjectFile({ projectId: 'p1', filePath: '/repo/src/a.ts' });

    const space = useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key];
    expect(space.tabs).toHaveLength(1);
    expect(space.tabs[0].id).toBe(firstId);
  });

  it('worktree 激活：tab 落 worktree 键空间，路径按 worktree 根 canonical（与读取单元同源）', async () => {
    useWorkspaceStore.getState().setActiveWorkspace('p1', '/wt');

    await openProjectFile({ projectId: 'p1', filePath: 'src/a.ts' });

    const space = useEditorStore.getState().tabs[WorkspaceSession.of('p1', '/wt').key];
    expect(space).toBeDefined();
    expect(space.tabs[0].id).toMatch(/^file-tab:/);
    expect(space.tabs[0].data.kind === 'file' && space.tabs[0].data.filePath).toBe('/wt/src/a.ts');
    // 读取地址与身份基准必须是同一个单元：基准=worktree 根、地址 worktreePath='/wt'，
    // 否则后端 InProject containment 拒绝（worktree 激活时 quick-open 静默失效）。
    expect(readFileContentMock).toHaveBeenCalledWith(
      { projectId: 'p1', worktreePath: '/wt' },
      '/wt/src/a.ts',
    );
  });

  /**
   * 单一表示回归：单元归属按 **projectId** 取（旧的全局镜像只有一个槽位，p2 激活 worktree
   * 后 p1 的 tab 会被写进 p2 的键空间 → 打开的文件在 p1 视图里根本不存在）。
   */
  it('其它项目激活 worktree 不影响本项目的键空间', async () => {
    useWorkspaceStore.getState().setActiveWorkspace('p2', '/wt-of-p2');

    await openProjectFile({ projectId: 'p1', filePath: 'src/a.ts' });

    const space = useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key];
    expect(space.tabs[0].data.kind === 'file' && space.tabs[0].data.filePath).toBe(
      '/repo/src/a.ts',
    );
    expect(
      useEditorStore.getState().tabs[WorkspaceSession.of('p1', '/wt-of-p2').key],
    ).toBeUndefined();
  });

  /**
   * 入参可能是**身份**而非文件路径：最近文件列表存的就是 tab 身份，而虚拟源码
   * （`dap-source:`）与 jdt 都不是文件系统路径。用 `canonicalFsPath` 会把它们当相对路径
   * 拼上项目根（`/repo/dap-source:/9/f9`）⇒ 开出「伪路径」tab，与停点打开的同一份源码
   * 变成两个身份。故这里必须走身份入口（`sourceIdentityOf`）。
   */
  it('身份化入参（dap-source: 虚拟源码）→ 原样作为 tab 身份，不拼项目根', async () => {
    await openProjectFile({ projectId: 'p1', filePath: 'dap-source:/9/f9' });

    const space = useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key];
    expect(space.tabs[0].data.kind === 'file' && space.tabs[0].data.filePath).toBe(
      'dap-source:/9/f9',
    );
  });

  it('身份化入参（jdt 展示路径）→ 原样，且与停点打开的 JDK 源码是同一个 tab', async () => {
    await openProjectFile({ projectId: 'p1', filePath: 'jdt:/java.base/java/io/PrintStream.java' });

    const space = useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key];
    expect(space.tabs[0].data.kind === 'file' && space.tabs[0].data.filePath).toBe(
      'jdt:/java.base/java/io/PrintStream.java',
    );
  });

  it('JDK 解压缓存路径 → 收敛为 jdt 身份（同一份源码一种身份）', async () => {
    await openProjectFile({
      projectId: 'p1',
      filePath:
        '/home/u/.neeko/java-src-cache/jdk-src-21.0.12.1/java.base/java/io/PrintStream.java',
    });

    const space = useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key];
    expect(space.tabs[0].data.kind === 'file' && space.tabs[0].data.filePath).toBe(
      'jdt:/java.base/java/io/PrintStream.java',
    );
  });
});

/**
 * 语言扩展就绪屏障：openProjectFile 在读内容 / 建 tab **之前** `await getLanguageExtension`
 * （与 runner/sourceTab 停点打开同款屏障；in-flight 去重 + 缓存命中即时返回）——
 * 扩展就绪后 tab 才挂载，CodeMirror 只配置一次，消灭「兑现后 reconfigure 重排」。
 * quick-open 语义为 last-write-wins：屏障后不做许可复检（mock 手法对齐
 * navigate.test.ts 的屏障 describe）。
 */
describe('openProjectFile — 语言扩展就绪屏障（await getLanguageExtension）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    langExtMock.mockResolvedValue(null);
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
    useProjectStore.setState({
      projects: [{ id: 'p1', name: 'p1', path: '/repo' } as never],
      activeProjectId: 'p1',
    });
    useWorkspaceStore.setState({ byProject: {} });
    readFileContentMock.mockImplementation(async (_projectId: string, p: string) => ({
      path: p,
      content: 'x',
      size: 1,
      is_binary: false,
    }));
  });

  it('does_not_read_content_or_add_the_tab_until_the_language_extension_is_ready', async () => {
    let releaseLang!: (value: null) => void;
    langExtMock.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          releaseLang = resolve;
        }),
    );

    const pending = openProjectFile({ projectId: 'p1', filePath: 'src/a.ts' });
    await flushMicrotasks();

    // 屏障等待期间（扩展未就绪）：不读内容、不建 tab。
    expect(langExtMock).toHaveBeenCalledWith('/repo/src/a.ts');
    expect(readFileContentMock).not.toHaveBeenCalled();
    expect(useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key]).toBeUndefined();

    releaseLang(null);
    await pending;

    // 屏障放行后照常提交（读内容 + 建 tab）。
    expect(useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key].tabs).toHaveLength(
      1,
    );
  });
});
