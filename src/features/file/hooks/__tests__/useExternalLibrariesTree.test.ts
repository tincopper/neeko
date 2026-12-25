import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LspExternalRootSnapshotDto } from '@/features/lsp/api/lspApiTypes';
import type { FileNode } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

const h = vi.hoisted(() => ({
  ensure: vi.fn(),
  downloadSources: vi.fn(),
  refresh: vi.fn(),
  listRootFiles: vi.fn(),
  readArchiveEntry: vi.fn(),
  workspaceSymbols: vi.fn(),
  openExternalReadOnlyFile: vi.fn(),
}));

vi.mock('@/features/lsp/store/externalRootsStore', () => ({
  useExternalRootsStore: { getState: () => ({ ensure: h.ensure, refresh: h.refresh }) },
}));

vi.mock('@/features/lsp/api/lspApi', () => ({
  lspListExternalRootFiles: h.listRootFiles,
  lspReadExternalArchiveEntry: h.readArchiveEntry,
  lspDownloadArchiveSources: h.downloadSources,
  lspWorkspaceSymbols: h.workspaceSymbols,
}));

vi.mock('@/features/quick-open', () => ({
  openExternalReadOnlyFile: h.openExternalReadOnlyFile,
}));

import { EXTERNAL_LIBRARIES_ROOT_ID } from '../../utils/externalLibraryTree';
import { useExternalLibrariesTree } from '../useExternalLibrariesTree';

const PROJECT_ID = 'proj-1' as ProjectId;

const SNAPSHOT: LspExternalRootSnapshotDto = {
  projectPath: '/repo',
  languageId: 'go',
  roots: [
    {
      kind: 'sdkStdlib',
      label: 'GOROOT',
      path: '/usr/local/go/src',
      languageId: 'go',
      available: true,
    },
    {
      kind: 'dependencyCache',
      label: 'Module Cache',
      path: '/home/dev/go/pkg/mod',
      languageId: 'go',
      available: true,
    },
    {
      kind: 'sdkStdlib',
      label: 'rust stdlib',
      path: '/rust/library',
      languageId: 'rust',
      available: false,
      hint: 'rustup component add rust-src',
    },
  ],
  entries: [
    {
      kind: 'dependencyCache',
      label: 'testify@v1.9.0',
      path: '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0',
      languageId: 'go',
      available: true,
    },
  ],
};

const DIRS: Record<string, FileNode[]> = {
  '': [{ name: 'main.go', path: 'main.go', is_dir: false, children: [] }],
};

async function setup(dirs: Record<string, FileNode[]> = DIRS) {
  const view = renderHook(() =>
    useExternalLibrariesTree({
      projectId: PROJECT_ID,
      projectPath: '/repo',
      dirs,
    }),
  );
  await act(async () => {
    await flushMicrotasks();
  });
  expect(view.result.current.rows.some((r) => r.node.path === EXTERNAL_LIBRARIES_ROOT_ID)).toBe(
    true,
  );
  return view;
}

describe('useExternalLibrariesTree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.ensure.mockResolvedValue(SNAPSHOT);
    h.refresh.mockResolvedValue(SNAPSHOT);
    h.downloadSources.mockResolvedValue({ path: '/m2/demo-sources.jar', reused: false });
    // 默认：workspace/symbol 无匹配（JDK 叶子保持 rawless 只读页）
    h.workspaceSymbols.mockResolvedValue({ symbols: [], truncated: false });
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) => {
        if (rootPath !== '/usr/local/go/src') {
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        if (opts?.subpath === 'fmt') {
          return {
            files: ['/usr/local/go/src/fmt/print.go'],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        return {
          files: ['/usr/local/go/src/main.go'],
          dirs: ['/usr/local/go/src/fmt'],
          archiveDirs: [],
          archiveFiles: [],
          archiveHasSources: true,
          truncated: false,
        };
      },
    );
  });

  it('快照加载后渲染 External Libraries 顶层节点（计数）且默认折叠', async () => {
    const { result } = await setup();
    const top = result.current.rows.find((r) => r.node.path === EXTERNAL_LIBRARIES_ROOT_ID);
    expect(top?.depth).toBe(0);
    expect(top?.node.external).toMatchObject({ syntheticRoot: true, count: 3 });
    expect(result.current.rows.some((r) => r.node.name === 'GOROOT')).toBe(false);
    expect(h.ensure).toHaveBeenCalledWith('/repo', 'go');
  });

  it('展开顶层后见各库根（含不可用根禁用 + hint），再展开 GOROOT 懒加载子项', async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });

    const libraryNames = result.current.rows.map((r) => r.node.name);
    expect(libraryNames).toContain('GOROOT');
    expect(libraryNames).toContain('Module Cache');
    expect(libraryNames).toContain('rust stdlib');
    const rustNode = result.current.rows.find((r) => r.node.name === 'rust stdlib')?.node;
    expect(rustNode?.external).toMatchObject({
      disabled: true,
      hint: 'rustup component add rust-src',
    });

    await act(async () => {
      await result.current.toggle('/usr/local/go/src');
    });
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'go', '/usr/local/go/src', {
      subpath: undefined,
      maxDepth: 1,
      filterExtensions: false,
    });
    const names = result.current.rows.map((r) => r.node.name);
    expect(names).toContain('fmt');
    expect(names).toContain('main.go');

    // 子目录展开：subpath = fmt
    await act(async () => {
      await result.current.toggle('/usr/local/go/src/fmt');
    });
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'go', '/usr/local/go/src', {
      subpath: 'fmt',
      maxDepth: 1,
      filterExtensions: false,
    });
    expect(result.current.rows.map((r) => r.node.name)).toContain('print.go');

    // 外部文件只读打开带 origin
    await act(async () => {
      await result.current.openFile('/usr/local/go/src/fmt/print.go');
    });
    expect(h.openExternalReadOnlyFile).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      filePath: '/usr/local/go/src/fmt/print.go',
      origin: { kind: 'sdkStdlib', label: 'GOROOT', rootPath: '/usr/local/go/src' },
    });
  });

  it('顶层合成节点 extlib:root 被识别为外部路径（点击不会被误分流到工作区树）', async () => {
    const { result } = await setup();
    expect(result.current.hasExternal(EXTERNAL_LIBRARIES_ROOT_ID)).toBe(true);
    expect(result.current.hasExternal('/usr/local/go/src')).toBe(true);
    expect(result.current.hasExternal('src/main.go')).toBe(false);
  });

  it('不可用根不可展开（不触发列举请求）', async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/rust/library');
    });
    expect(h.listRootFiles).not.toHaveBeenCalledWith(
      '/repo',
      'rust',
      '/rust/library',
      expect.anything(),
    );
  });

  it('依赖缓存根展开显示嵌套条目（静态预置，无需 IPC）', async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/home/dev/go/pkg/mod');
    });
    expect(h.listRootFiles).not.toHaveBeenCalled();
    const entry = result.current.rows.find(
      (r) => r.node.path === '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0',
    );
    expect(entry?.node.name).toBe('testify@v1.9.0');
  });

  it('列举失败显示 error 状态，retry 可恢复（工作区树不受影响）', async () => {
    h.listRootFiles.mockRejectedValueOnce(new Error('denied'));
    const { result } = await setup();
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/usr/local/go/src');
    });
    const errored = result.current.rows.find((r) => r.node.path === '/usr/local/go/src');
    expect(errored?.node.dir_state).toBe('error');

    await act(async () => {
      await result.current.retry('/usr/local/go/src');
    });
    const recovered = result.current.rows.find((r) => r.node.path === '/usr/local/go/src');
    expect(recovered?.node.dir_state).toBe('loaded');
    expect(result.current.rows.map((r) => r.node.name)).toContain('fmt');
  });

  it('归档根逐层展开到包目录与 .java 叶子，叶子经后端落盘后只读打开（与跳转同一路径）', async () => {
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'archive',
          label: 'JDK Sources',
          path: '/jdk/lib/src.zip',
          languageId: 'java',
          available: true,
        },
      ],
      entries: [],
    } satisfies LspExternalRootSnapshotDto);
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) => {
        if (rootPath !== '/jdk/lib/src.zip') {
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        if (!opts?.subpath) {
          return {
            files: [],
            dirs: [],
            archiveDirs: ['java.base'],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        if (opts.subpath === 'java.base') {
          return {
            files: [],
            dirs: [],
            archiveDirs: ['java.base/java'],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        return {
          files: [],
          dirs: [],
          archiveDirs: [],
          archiveFiles: ['java.base/java/lang/String.java'],
          truncated: false,
        };
      },
    );
    h.readArchiveEntry.mockResolvedValue({
      path: '/home/u/.neeko/java-src-cache/jdk-src-21/java.base/java/lang/String.java',
      content: 'class String {}',
      size: 16,
      isBinary: false,
    });

    // 语言集合由已加载工作区目录的扩展名推导 → 必须含 `.java` 才走 java 快照
    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });

    // ① 归档根展开 → 模块行（可展开，非禁用）
    await act(async () => {
      await result.current.toggle('/jdk/lib/src.zip');
    });
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'java', '/jdk/lib/src.zip', {
      subpath: undefined,
      maxDepth: 1,
      filterExtensions: false,
    });
    const moduleNode = result.current.rows.find((r) => r.node.name === 'java.base')?.node;
    expect(moduleNode?.is_dir).toBe(true);
    expect(moduleNode?.external?.disabled).toBeUndefined();

    // ② 模块 → 包目录（subpath = 条目前缀）
    const modulePath = moduleNode?.path as string;
    await act(async () => {
      await result.current.toggle(modulePath);
    });
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'java', '/jdk/lib/src.zip', {
      subpath: 'java.base',
      maxDepth: 1,
      filterExtensions: false,
    });
    const pkgNode = result.current.rows.find((r) => r.node.name === 'java')?.node;
    expect(pkgNode?.is_dir).toBe(true);

    // ③ 包 → .java 叶子
    await act(async () => {
      await result.current.toggle(pkgNode?.path as string);
    });
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'java', '/jdk/lib/src.zip', {
      subpath: 'java.base/java',
      maxDepth: 1,
      filterExtensions: false,
    });
    const leaf = result.current.rows.find((r) => r.node.name === 'String.java')?.node;
    expect(leaf?.is_dir).toBe(false);

    // ④ 点开叶子：经归档读取命令落盘，再用落盘真实路径只读打开
    await act(async () => {
      await result.current.openFile(leaf?.path as string);
    });
    expect(h.readArchiveEntry).toHaveBeenCalledWith(
      '/repo',
      'java',
      '/jdk/lib/src.zip',
      'java.base/java/lang/String.java',
    );
    expect(h.openExternalReadOnlyFile).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      filePath: '/home/u/.neeko/java-src-cache/jdk-src-21/java.base/java/lang/String.java',
      origin: { kind: 'archive', label: 'JDK Sources', rootPath: '/jdk/lib/src.zip' },
      virtualUri: undefined,
      externalArchive: {
        archivePath: '/jdk/lib/src.zip',
        entryPath: 'java.base/java/lang/String.java',
      },
    });
  });

  it('JDK 归档叶子：workspace/symbol 唯一命中时把原始 jdt uri 写入 virtualUri', async () => {
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'archive',
          label: 'JDK Sources',
          path: '/jdk/lib/src.zip',
          languageId: 'java',
          available: true,
        },
      ],
      entries: [],
    } satisfies LspExternalRootSnapshotDto);
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) => {
        if (rootPath !== '/jdk/lib/src.zip') {
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        if (opts?.subpath === 'java.base/java') {
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: ['java.base/java/lang/String.java'],
            archiveHasSources: true,
            truncated: false,
          };
        }
        if (opts?.subpath === 'java.base') {
          return {
            files: [],
            dirs: [],
            archiveDirs: ['java.base/java'],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        return {
          files: [],
          dirs: [],
          archiveDirs: ['java.base'],
          archiveFiles: [],
          archiveHasSources: true,
          truncated: false,
        };
      },
    );
    h.readArchiveEntry.mockResolvedValue({
      path: '/home/u/.neeko/java-src-cache/jdk-src-21/java.base/java/lang/String.java',
      content: 'class String {}',
      size: 16,
      isBinary: false,
    });
    h.workspaceSymbols.mockResolvedValue({
      symbols: [
        {
          name: 'String',
          kind: 5,
          uri: 'jdt://contents/java.base/java.lang/String.class?=q',
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        },
      ],
      truncated: false,
    });

    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/jdk/lib/src.zip');
    });
    await act(async () => {
      await result.current.toggle(
        result.current.rows.find((r) => r.node.name === 'java.base')!.node.path,
      );
    });
    await act(async () => {
      await result.current.toggle(
        result.current.rows.find((r) => r.node.name === 'java')!.node.path,
      );
    });
    const leaf = result.current.rows.find((r) => r.node.name === 'String.java')?.node;
    await act(async () => {
      await result.current.openFile(leaf?.path as string);
    });

    expect(h.workspaceSymbols).toHaveBeenCalledWith('/repo', 'java', 'String');
    expect(h.openExternalReadOnlyFile).toHaveBeenCalledWith(
      expect.objectContaining({
        virtualUri: 'jdt://contents/java.base/java.lang/String.class?=q',
      }),
    );
  });

  it('rescan 重探该节点语言并保留展开态（重探不该让面板折叠）', async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    expect(result.current.rows.some((r) => r.node.name === 'GOROOT')).toBe(true);

    await act(async () => {
      await result.current.rescan('/usr/local/go/src');
    });
    expect(h.refresh).toHaveBeenCalledWith('/repo', 'go');
    // 关键：重探后顶层仍是展开态（根表被替换，但展开态与子项缓存保留）
    expect(result.current.rows.some((r) => r.node.name === 'GOROOT')).toBe(true);
  });

  it('rescan 未知路径时退化为全部语言重探', async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.rescan('extlib:root');
    });
    expect(h.refresh).toHaveBeenCalledWith('/repo', 'go');
  });

  it('reload 丢弃子项缓存并重新列举（右键 Reload）', async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/usr/local/go/src');
    });
    const callsBefore = h.listRootFiles.mock.calls.length;
    await act(async () => {
      await result.current.reload('/usr/local/go/src');
    });
    expect(h.listRootFiles.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(result.current.rows.some((r) => r.node.name === 'fmt')).toBe(true);
  });

  it('切换项目时不渲染上一个项目的库树（展开态与子项也不得带过来）', async () => {
    h.ensure.mockImplementation(async (projectPath: string) => ({
      projectPath,
      languageId: 'go',
      roots: [
        {
          kind: 'sdkStdlib',
          label: projectPath === '/repo' ? 'GOROOT-A' : 'GOROOT-B',
          path: `${projectPath}/go/src`,
          languageId: 'go',
          available: true,
        },
      ],
      entries: [],
    }));

    const view = renderHook(
      ({ projectPath }: { projectPath: string }) =>
        useExternalLibrariesTree({ projectId: PROJECT_ID, projectPath, dirs: DIRS }),
      { initialProps: { projectPath: '/repo' } },
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(view.result.current.rows.some((r) => r.node.path === EXTERNAL_LIBRARIES_ROOT_ID)).toBe(
      true,
    );
    await act(async () => {
      await view.result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    expect(view.result.current.rows.some((r) => r.node.name === 'GOROOT-A')).toBe(true);

    // 切到另一个项目：新快照到达前不得看到旧项目的根，也不得继承展开态
    let release: (v: unknown) => void = () => {};
    h.ensure.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              projectPath: '/repo2',
              languageId: 'go',
              roots: [
                {
                  kind: 'sdkStdlib',
                  label: 'GOROOT-B',
                  path: '/repo2/go/src',
                  languageId: 'go',
                  available: true,
                },
              ],
              entries: [],
            });
        }),
    );
    view.rerender({ projectPath: '/repo2' });

    expect(view.result.current.rows).toEqual([]);

    await act(async () => {
      release(null);
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(view.result.current.rows.some((r) => r.node.path === EXTERNAL_LIBRARIES_ROOT_ID)).toBe(
      true,
    );
    // 新项目默认折叠（旧项目的展开态没有被带过来）
    expect(view.result.current.rows.some((r) => r.node.name === 'GOROOT-B')).toBe(false);
    expect(view.result.current.rows.some((r) => r.node.name === 'GOROOT-A')).toBe(false);
  });

  it('Maven 仓库根下 .jar 可展开（IDEA jar 模型），打开 jar 内 .java 时门控传归档路径', async () => {
    const JAR = '/home/u/.m2/repository/com/example/demo-1.0.jar';
    const SRC = '/home/u/.m2/repository/com/example/demo-1.0-sources.jar';
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'dependencyCache',
          label: 'Maven Repository',
          path: '/home/u/.m2/repository',
          languageId: 'java',
          available: true,
        },
      ],
      entries: [],
    });
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) => {
        if (rootPath === '/home/u/.m2/repository' && !opts?.subpath) {
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveHasSources: true,
            archiveContainers: [JAR],
            truncated: false,
          };
        }
        // 展开 jar 与包目录：门控 rootPath 都必须是归档文件自身
        if (rootPath === JAR && !opts?.subpath) {
          return {
            files: [],
            dirs: [],
            archiveDirs: ['com/example'],
            archiveFiles: [],
            archiveSourcePath: SRC,
            archiveHasSources: true,
            archiveContainers: [],
            truncated: false,
          };
        }
        return {
          files: [],
          dirs: [],
          archiveDirs: [],
          archiveFiles: ['com/example/Demo.java'],
          archiveSourcePath: SRC,
          archiveHasSources: true,
          archiveContainers: [],
          truncated: false,
        };
      },
    );
    h.readArchiveEntry.mockResolvedValue({
      path: '/home/u/.neeko/java-src-cache/demo-1.0/com/example/Demo.java',
      content: 'class Demo {}',
      size: 13,
      isBinary: false,
    });

    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/home/u/.m2/repository');
    });

    const jarNode = result.current.rows.find((r) => r.node.name === 'demo-1.0.jar')?.node;
    expect(jarNode).toBeDefined();
    expect(jarNode?.is_dir).toBe(false);
    expect(jarNode?.external).toMatchObject({ expandable: true });

    // jar 行点击是「展开」：列举门控用归档文件自身作为 rootPath
    await act(async () => {
      await result.current.toggle(jarNode?.path as string);
    });
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'java', JAR, {
      subpath: undefined,
      maxDepth: 1,
      filterExtensions: false,
    });

    const pkg = result.current.rows.find((r) => r.node.name === 'example')?.node;
    expect(pkg).toBeDefined();
    // 归档节点 id 锚定可见 binary jar（忽略不可见的 -sources.jar 回报）
    expect(pkg?.path).toBe(`extlib:archive:${JAR}:com/example`);
    await act(async () => {
      await result.current.toggle(pkg?.path as string);
    });
    const leaf = result.current.rows.find((r) => r.node.name === 'Demo.java')?.node;
    expect(leaf).toBeDefined();
    expect(leaf?.path).toBe(`extlib:archive:${JAR}:com/example/Demo.java`);

    await act(async () => {
      await result.current.openFile(leaf?.path as string);
    });
    expect(h.readArchiveEntry).toHaveBeenCalledWith('/repo', 'java', JAR, 'com/example/Demo.java');
    expect(h.openExternalReadOnlyFile).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      filePath: '/home/u/.neeko/java-src-cache/demo-1.0/com/example/Demo.java',
      origin: {
        kind: 'dependencyCache',
        label: 'Maven Repository',
        rootPath: '/home/u/.m2/repository',
      },
      externalArchive: { archivePath: JAR, entryPath: 'com/example/Demo.java' },
    });
  });

  it('缺源码的 jar 行尾带下载图标：点击后下载、父层刷新为「可展开」并自动展开', async () => {
    const JAR = '/home/u/.m2/repository/com/example/demo-1.0.jar';
    let hasSources = false;
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'dependencyCache',
          label: 'Maven Repository',
          path: '/home/u/.m2/repository',
          languageId: 'java',
          available: true,
        },
      ],
      entries: [],
    });
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) => {
        if (rootPath === '/home/u/.m2/repository') {
          // 根层：只有一个 group 目录
          if (!opts?.subpath) {
            return {
              files: [],
              dirs: ['/home/u/.m2/repository/com'],
              archiveDirs: [],
              archiveFiles: [],
              archiveContainers: [],
              downloadableArchives: [],
              archiveHasSources: true,
              truncated: false,
            };
          }
          // 版本目录层：无源码 → downloadableArchives；下载后 → archiveContainers（可展开）
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveContainers: hasSources ? [JAR] : [],
            downloadableArchives: hasSources
              ? []
              : [{ path: JAR, sourcesName: 'demo-1.0-sources.jar' }],
            archiveHasSources: true,
            truncated: false,
          };
        }
        // jar 层（门控 rootPath = 归档自身）
        return {
          files: [],
          dirs: [],
          archiveDirs: ['com'],
          archiveFiles: [],
          archiveContainers: [],
          downloadableArchives: [],
          archiveHasSources: hasSources,
          archiveSourcePath: hasSources
            ? '/home/u/.m2/repository/com/example/demo-1.0-sources.jar'
            : null,
          truncated: false,
        };
      },
    );

    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/home/u/.m2/repository');
    });
    await act(async () => {
      await result.current.toggle('/home/u/.m2/repository/com');
    });

    const jar = result.current.rows.find((r) => r.node.path === JAR)?.node;
    expect(jar).toBeDefined();
    // 行就是 jar 自己（不新增提示行），行尾带下载图标 + hover 提示
    expect(jar?.external).toMatchObject({ downloadSources: true });
    expect(jar?.external?.downloadHint).toBe('Download demo-1.0-sources.jar');
    expect(jar?.external?.expandable).toBeUndefined();

    hasSources = true;
    await act(async () => {
      await result.current.downloadSources(JAR);
    });

    expect(h.downloadSources).toHaveBeenCalledWith('/repo', 'java', JAR);
    // 父层刷新后：下载图标消失、jar 可展开，且已自动展开出源码目录
    const refreshed = result.current.rows.find((r) => r.node.path === JAR)?.node;
    expect(refreshed?.external?.downloadSources).toBeUndefined();
    expect(refreshed?.external?.expandable).toBe(true);
    expect(result.current.rows.some((r) => r.node.name === 'com')).toBe(true);
  });

  it('下载失败给通知（不静默），且清空下载中状态（可重试）', async () => {
    const JAR = '/home/u/.m2/repository/com/example/demo-1.0.jar';
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'dependencyCache',
          label: 'Maven Repository',
          path: '/home/u/.m2/repository',
          languageId: 'java',
          available: true,
        },
      ],
      entries: [],
    });
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) =>
        rootPath !== '/home/u/.m2/repository' || opts?.subpath
          ? {
              files: [],
              dirs: [],
              archiveDirs: [],
              archiveFiles: [],
              archiveContainers: [],
              downloadableArchives: [{ path: JAR, sourcesName: 'demo-1.0-sources.jar' }],
              archiveHasSources: true,
              truncated: false,
            }
          : {
              files: [],
              dirs: ['/home/u/.m2/repository/com'],
              archiveDirs: [],
              archiveFiles: [],
              archiveContainers: [],
              downloadableArchives: [],
              archiveHasSources: true,
              truncated: false,
            },
    );
    h.downloadSources.mockRejectedValue(new Error('No checksum available'));

    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/home/u/.m2/repository');
    });
    await act(async () => {
      await result.current.toggle('/home/u/.m2/repository/com');
    });

    await act(async () => {
      await result.current.downloadSources(JAR);
    });
    // 失败后不残留下载中状态（可重试），行仍在
    expect(result.current.downloadingPath).toBeNull();
    expect(result.current.rows.some((r) => r.node.external?.downloadSources === true)).toBe(true);
  });

  it('下载期间 jar 行带 downloading 标记（图标变 spinner）', async () => {
    const JAR = '/home/u/.m2/repository/com/example/demo-1.0.jar';
    let releaseDownload: () => void = () => {};
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'dependencyCache',
          label: 'Maven Repository',
          path: '/home/u/.m2/repository',
          languageId: 'java',
          available: true,
        },
      ],
      entries: [],
    });
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) => {
        if (rootPath === JAR) {
          // jar 层
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveContainers: [],
            downloadableArchives: [],
            archiveHasSources: false,
            truncated: false,
          };
        }
        if (opts?.subpath === 'com') {
          // 版本目录层：缺源码 → 下载图标
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveContainers: [],
            downloadableArchives: [{ path: JAR, sourcesName: 'demo-1.0-sources.jar' }],
            archiveHasSources: true,
            truncated: false,
          };
        }
        return {
          files: [],
          dirs: ['/home/u/.m2/repository/com'],
          archiveDirs: [],
          archiveFiles: [],
          archiveContainers: [],
          downloadableArchives: [],
          archiveHasSources: true,
          truncated: false,
        };
      },
    );
    h.downloadSources.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseDownload = () => resolve({ path: '/m2/demo-sources.jar', reused: false });
        }),
    );

    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/home/u/.m2/repository');
    });
    await act(async () => {
      await result.current.toggle('/home/u/.m2/repository/com');
    });

    act(() => {
      void result.current.downloadSources(JAR);
    });
    await act(async () => {
      await flushMicrotasks();
    });
    const row = result.current.rows.find((r) => r.node.path === JAR)?.node;
    expect(row?.external?.downloading).toBe(true);

    await act(async () => {
      releaseDownload();
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.downloadingPath).toBeNull();
  });

  it('树视图列举必须传 filterExtensions: false（库内非源码文件也要能看到）', async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/usr/local/go/src');
    });
    // 关键：树 = 全部文件；若漏传，后端默认 true 会按 .go 过滤掉 README / LICENSE
    expect(h.listRootFiles).toHaveBeenCalledWith(
      '/repo',
      'go',
      '/usr/local/go/src',
      expect.objectContaining({ filterExtensions: false }),
    );
  });

  it('locate external-fs：逐级展开祖先链并选中叶子', async () => {
    const { result } = await setup();
    let ok = false;
    await act(async () => {
      ok = await result.current.locate({
        kind: 'external-fs',
        path: '/usr/local/go/src/main.go',
        languageId: 'go',
      });
    });

    expect(ok).toBe(true);
    expect(result.current.rows.some((r) => r.node.path === '/usr/local/go/src/main.go')).toBe(true);
    expect(result.current.selectedPath).toBe('/usr/local/go/src/main.go');
  });

  it('locate 未命中（不在任何注册根下）→ false 且不改选中', async () => {
    const { result } = await setup();
    let ok = true;
    await act(async () => {
      ok = await result.current.locate({
        kind: 'external-fs',
        path: '/not/a/registered/root/x.go',
        languageId: 'go',
      });
    });

    expect(ok).toBe(false);
    expect(result.current.selectedPath).toBeNull();
  });

  it('locate external-archive（已预展开路径）：按 locator 展开归档并选中叶子', async () => {
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'archive',
          label: 'JDK Sources',
          path: '/jdk/lib/src.zip',
          languageId: 'java',
          available: true,
        },
      ],
      entries: [],
    } satisfies LspExternalRootSnapshotDto);
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) => {
        if (rootPath !== '/jdk/lib/src.zip') {
          return {
            files: [],
            dirs: [],
            archiveDirs: [],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        if (!opts?.subpath) {
          return {
            files: [],
            dirs: [],
            archiveDirs: ['java.base'],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        if (opts.subpath === 'java.base') {
          return {
            files: [],
            dirs: [],
            archiveDirs: ['java.base/java'],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        if (opts.subpath === 'java.base/java') {
          return {
            files: [],
            dirs: [],
            archiveDirs: ['java.base/java/lang'],
            archiveFiles: [],
            archiveHasSources: true,
            truncated: false,
          };
        }
        return {
          files: [],
          dirs: [],
          archiveDirs: [],
          archiveFiles: ['java.base/java/lang/String.java'],
          archiveHasSources: true,
          truncated: false,
        };
      },
    );

    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    // 模拟用户先从树里展开到归档根（meta 里才有该节点）
    await act(async () => {
      await result.current.toggle(EXTERNAL_LIBRARIES_ROOT_ID);
    });
    await act(async () => {
      await result.current.toggle('/jdk/lib/src.zip');
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.locate({
        kind: 'external-archive',
        archivePath: '/jdk/lib/src.zip',
        entryPath: 'java.base/java/lang/String.java',
        languageId: 'java',
      });
    });

    const leafId = 'extlib:archive:/jdk/lib/src.zip:java.base/java/lang/String.java';
    expect(ok).toBe(true);
    expect(result.current.rows.some((r) => r.node.path === leafId)).toBe(true);
    expect(result.current.selectedPath).toBe(leafId);
  });

  it('locate external-archive（Maven 冷启动）：不预展开，逐级展开依赖条目→jar→归档并选中叶子', async () => {
    const ROOT = '/home/u/.m2/repository';
    const ENTRY = `${ROOT}/com/example/demo/1.0`;
    const JAR = `${ENTRY}/demo-1.0.jar`;
    const SRC = `${ENTRY}/demo-1.0-sources.jar`;
    const LEAF_ID = `extlib:archive:${JAR}:com/example/Demo.java`;
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'dependencyCache',
          label: 'Maven Repository',
          path: ROOT,
          languageId: 'java',
          available: true,
        },
      ],
      entries: [
        {
          kind: 'dependencyCache',
          label: 'demo-1.0',
          path: ENTRY,
          languageId: 'java',
          available: true,
        },
      ],
    } satisfies LspExternalRootSnapshotDto);
    const emptyListing = {
      files: [],
      dirs: [],
      archiveDirs: [],
      archiveFiles: [],
      archiveContainers: [],
      archiveHasSources: true,
      truncated: false,
    };
    h.listRootFiles.mockImplementation(
      async (_p: string, _l: string, rootPath: string, opts?: { subpath?: string }) => {
        if (rootPath === ENTRY && !opts?.subpath) {
          return { ...emptyListing, archiveContainers: [JAR] };
        }
        if (rootPath === JAR && !opts?.subpath) {
          return { ...emptyListing, archiveDirs: ['com/example'], archiveSourcePath: SRC };
        }
        if (rootPath === JAR && opts?.subpath === 'com/example') {
          return {
            ...emptyListing,
            archiveFiles: ['com/example/Demo.java'],
            archiveSourcePath: SRC,
          };
        }
        return emptyListing;
      },
    );

    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    // 冷启动：未预展开任何外部节点
    expect(h.listRootFiles).not.toHaveBeenCalled();

    let ok = false;
    await act(async () => {
      ok = await result.current.locate({
        kind: 'external-archive',
        archivePath: JAR,
        entryPath: 'com/example/Demo.java',
        languageId: 'java',
      });
    });

    expect(ok).toBe(true);
    expect(result.current.selectedPath).toBe(LEAF_ID);
    expect(result.current.rows.some((r) => r.node.path === LEAF_ID)).toBe(true);
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'java', ENTRY, {
      subpath: undefined,
      maxDepth: 1,
      filterExtensions: false,
    });
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'java', JAR, {
      subpath: 'com/example',
      maxDepth: 1,
      filterExtensions: false,
    });
    // 可见 jar 节点与叶子 id 锚定 binary jar，不写隐藏的 -sources.jar
    expect(result.current.rows.some((r) => r.node.path === JAR)).toBe(true);
    expect(result.current.rows.some((r) => r.node.path.includes(SRC))).toBe(false);
  });

  it('locate external-archive：列举失败返回 false 且不修改选中', async () => {
    h.ensure.mockResolvedValue({
      projectPath: '/repo',
      languageId: 'java',
      roots: [
        {
          kind: 'archive',
          label: 'JDK Sources',
          path: '/jdk/lib/src.zip',
          languageId: 'java',
          available: true,
        },
      ],
      entries: [],
    } satisfies LspExternalRootSnapshotDto);
    h.listRootFiles.mockRejectedValue(new Error('denied'));

    const { result } = await setup({
      '': [{ name: 'Main.java', path: 'Main.java', is_dir: false, children: [] }],
    });
    act(() => {
      result.current.select('previous-selection');
    });

    let ok = true;
    await act(async () => {
      ok = await result.current.locate({
        kind: 'external-archive',
        archivePath: '/jdk/lib/src.zip',
        entryPath: 'java.base/java/lang/String.java',
        languageId: 'java',
      });
    });

    expect(ok).toBe(false);
    expect(result.current.selectedPath).toBe('previous-selection');
  });

  it('locate 归档未命中（不在任何注册根下）→ false 且不改选中', async () => {
    const { result } = await setup();
    act(() => {
      result.current.select('/usr/local/go/src');
    });

    let ok = true;
    await act(async () => {
      ok = await result.current.locate({
        kind: 'external-archive',
        archivePath: '/not/registered/src.zip',
        entryPath: 'a/B.java',
        languageId: 'java',
      });
    });

    expect(ok).toBe(false);
    expect(result.current.selectedPath).toBe('/usr/local/go/src');
  });
});
