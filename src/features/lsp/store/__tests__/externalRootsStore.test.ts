// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LspExternalRootSnapshotDto } from '../../api/lspApiTypes';
import { useExternalRootsStore } from '../externalRootsStore';

const lspGetExternalRoots = vi.hoisted(() => vi.fn());

vi.mock('../../api/lspApi', () => ({
  lspGetExternalRoots,
}));

function snapshot(overrides: Partial<LspExternalRootSnapshotDto> = {}): LspExternalRootSnapshotDto {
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

describe('externalRootsStore', () => {
  beforeEach(() => {
    lspGetExternalRoots.mockReset();
    useExternalRootsStore.getState().reset();
  });

  it('ensure 按 (projectPath, languageId) 分桶缓存并去重并发请求', async () => {
    let resolve!: (v: LspExternalRootSnapshotDto) => void;
    lspGetExternalRoots.mockReturnValueOnce(
      new Promise<LspExternalRootSnapshotDto>((r) => {
        resolve = r;
      }),
    );

    const p1 = useExternalRootsStore.getState().ensure('/repo', 'go');
    const p2 = useExternalRootsStore.getState().ensure('/repo', 'go');
    expect(lspGetExternalRoots).toHaveBeenCalledTimes(1);
    expect(lspGetExternalRoots).toHaveBeenCalledWith('/repo', 'go');

    resolve(snapshot());
    await expect(p1).resolves.toEqual(snapshot());
    await expect(p2).resolves.toEqual(snapshot());

    // 缓存命中：不再发请求
    await useExternalRootsStore.getState().ensure('/repo', 'go');
    expect(lspGetExternalRoots).toHaveBeenCalledTimes(1);
    expect(useExternalRootsStore.getState().getSnapshot('/repo', 'rust')).toBeNull();
  });

  it('ensure 失败返回 null 且不缓存（下次可重试）', async () => {
    lspGetExternalRoots.mockRejectedValueOnce(new Error('boom'));

    await expect(useExternalRootsStore.getState().ensure('/repo', 'go')).resolves.toBeNull();
    expect(useExternalRootsStore.getState().getSnapshot('/repo', 'go')).toBeNull();

    lspGetExternalRoots.mockResolvedValueOnce(snapshot());
    await expect(useExternalRootsStore.getState().ensure('/repo', 'go')).resolves.toEqual(
      snapshot(),
    );
  });

  it('classify 取最长前缀：依赖条目优先于依赖缓存根，标准库命中 GOROOT', async () => {
    lspGetExternalRoots.mockResolvedValueOnce(snapshot());
    await useExternalRootsStore.getState().ensure('/repo', 'go');

    expect(
      useExternalRootsStore
        .getState()
        .classify(
          '/repo',
          'go',
          '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0/require/require.go',
        ),
    ).toEqual({
      kind: 'dependencyCache',
      label: 'testify@v1.9.0',
      rootPath: '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0',
    });

    expect(
      useExternalRootsStore.getState().classify('/repo', 'go', '/usr/local/go/src/fmt/print.go'),
    ).toEqual({
      kind: 'sdkStdlib',
      label: 'GOROOT',
      rootPath: '/usr/local/go/src',
    });

    // 不在任何根下 → null；未加载快照的语言 → null
    expect(useExternalRootsStore.getState().classify('/repo', 'go', '/repo/main.go')).toBeNull();
    expect(
      useExternalRootsStore.getState().classify('/repo', 'rust', '/usr/local/go/src/a.go'),
    ).toBeNull();
  });

  it('不可用根不参与 classify，其 hint 由 unavailableHint 暴露', async () => {
    lspGetExternalRoots.mockResolvedValueOnce(
      snapshot({
        roots: [
          {
            kind: 'sdkStdlib',
            label: 'rust stdlib',
            path: '/rust/library',
            languageId: 'rust',
            available: false,
            hint: 'rustup component add rust-src',
          },
        ],
        entries: [],
      }),
    );
    await useExternalRootsStore.getState().ensure('/repo', 'rust');

    expect(
      useExternalRootsStore.getState().classify('/repo', 'rust', '/rust/library/std/src/lib.rs'),
    ).toBeNull();
    expect(useExternalRootsStore.getState().unavailableHint('/repo', 'rust')).toBe(
      'rustup component add rust-src',
    );
    expect(useExternalRootsStore.getState().unavailableHint('/repo', 'go')).toBeNull();
  });

  it('jdt:// 虚拟目标回退到同语言可用 Archive 根（JDK Sources）', async () => {
    lspGetExternalRoots.mockResolvedValueOnce(
      snapshot({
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
      }),
    );
    await useExternalRootsStore.getState().ensure('/repo', 'java');

    expect(
      useExternalRootsStore
        .getState()
        .classify('/repo', 'java', 'jdt:/java.base/java.lang/System.java'),
    ).toEqual({ kind: 'archive', label: 'JDK Sources', rootPath: '/jdk/lib/src.zip' });
  });
});
