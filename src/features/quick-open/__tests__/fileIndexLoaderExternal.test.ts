// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  ensure: vi.fn(),
  listRootFiles: vi.fn(),
}));

vi.mock('@/features/lsp/store/externalRootsStore', () => ({
  useExternalRootsStore: { getState: () => ({ ensure: h.ensure }) },
}));

vi.mock('@/features/lsp/api/lspApi', () => ({
  lspListExternalRootFiles: h.listRootFiles,
}));

import { clearExternalFileIndexCache, loadExternalFileIndex } from '../fileIndexLoader';

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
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
        languageId: 'go',
        available: false,
        hint: 'rustup component add rust-src',
      },
      {
        kind: 'archive',
        label: 'JDK Sources',
        path: '/jdk/lib/src.zip',
        languageId: 'go',
        available: true,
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
    ...overrides,
  };
}

describe('loadExternalFileIndex — Quick Open 外部懒索引', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearExternalFileIndexCache();
    h.ensure.mockResolvedValue(snapshot());
    h.listRootFiles.mockImplementation(async (_p: string, _l: string, rootPath: string) => {
      if (rootPath === '/usr/local/go/src') {
        return { files: ['/usr/local/go/src/fmt/print.go'], dirs: [], truncated: false };
      }
      return {
        files: ['/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0/require/require.go'],
        dirs: [],
        truncated: false,
      };
    });
  });

  it('从项目文件扩展名推导语言，只列 SdkStdlib 根与依赖条目（不列依赖缓存根/Archive/不可用根）', async () => {
    const entries = await loadExternalFileIndex('proj-1' as never, '/repo', ['main.go']);

    expect(h.ensure).toHaveBeenCalledWith('/repo', 'go');
    expect(h.listRootFiles).toHaveBeenCalledWith('/repo', 'go', '/usr/local/go/src');
    expect(h.listRootFiles).toHaveBeenCalledWith(
      '/repo',
      'go',
      '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0',
    );
    expect(h.listRootFiles).not.toHaveBeenCalledWith('/repo', 'go', '/home/dev/go/pkg/mod');
    expect(h.listRootFiles).not.toHaveBeenCalledWith('/repo', 'go', '/jdk/lib/src.zip');
    expect(h.listRootFiles).not.toHaveBeenCalledWith('/repo', 'go', '/rust/library');

    expect(entries).toEqual([
      {
        path: '/usr/local/go/src/fmt/print.go',
        label: 'GOROOT',
        rootPath: '/usr/local/go/src',
        kind: 'sdkStdlib',
      },
      {
        path: '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0/require/require.go',
        label: 'testify@v1.9.0',
        rootPath: '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0',
        kind: 'dependencyCache',
      },
    ]);
  });

  it('按项目缓存：第二次调用不再拉快照/列举', async () => {
    await loadExternalFileIndex('proj-1' as never, '/repo', ['main.go']);
    await loadExternalFileIndex('proj-1' as never, '/repo', ['main.go']);

    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.listRootFiles).toHaveBeenCalledTimes(2);
  });

  it('快照拉取失败返回空列表且不缓存（下次可重试）', async () => {
    h.ensure.mockResolvedValueOnce(null);

    await expect(loadExternalFileIndex('proj-1' as never, '/repo', ['main.go'])).resolves.toEqual(
      [],
    );

    await loadExternalFileIndex('proj-1' as never, '/repo', ['main.go']);
    expect(h.ensure).toHaveBeenCalledTimes(2);
  });

  it('单根列举失败不拖垮整批（其余根仍进入索引）', async () => {
    h.listRootFiles.mockImplementation(async (_p: string, _l: string, rootPath: string) => {
      if (rootPath === '/usr/local/go/src') throw new Error('remote timeout');
      return { files: ['/cache/require.go'], dirs: [], truncated: false };
    });

    const entries = await loadExternalFileIndex('proj-1' as never, '/repo', ['main.go']);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.path).toBe('/cache/require.go');
  });
});
