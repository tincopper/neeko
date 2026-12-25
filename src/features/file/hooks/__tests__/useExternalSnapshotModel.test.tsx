/* eslint-disable check-file/filename-naming-convention -- hook 测试与受测 hook 同名（项目既有形态） */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LspExternalRootSnapshotDto } from '@/features/lsp/api/lspApiTypes';
import { flushMicrotasks } from '@/testing/async';

const h = vi.hoisted(() => ({
  ensure: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/features/lsp/store/externalRootsStore', () => ({
  useExternalRootsStore: { getState: () => ({ ensure: h.ensure, refresh: h.refresh }) },
}));

import { useExternalSnapshotModel } from '../useExternalSnapshotModel';

function snapshot(projectPath: string, label: string): LspExternalRootSnapshotDto {
  return {
    projectPath,
    languageId: 'go',
    roots: [
      {
        kind: 'sdkStdlib',
        label,
        path: `${projectPath}/${label}`,
        languageId: 'go',
        available: true,
      },
    ],
    entries: [],
  };
}

function rootLabels(model: ReturnType<typeof useExternalSnapshotModel>['model']): string[] {
  return model.libraryNodes.map((n) => n.name);
}

describe('useExternalSnapshotModel — 切换项目不串数据', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('切到另一个项目时，新快照到达前不得继续渲染旧项目的库根', async () => {
    h.ensure.mockImplementation(async (projectPath: string) =>
      snapshot(projectPath, projectPath === '/a' ? 'A-GOROOT' : 'B-GOROOT'),
    );

    const { result, rerender } = renderHook(
      (props: { projectPath: string }) =>
        useExternalSnapshotModel({ projectPath: props.projectPath, languagesKey: 'go' }),
      { initialProps: { projectPath: '/a' } },
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rootLabels(result.current.model)).toEqual(['A-GOROOT']);

    // 让 B 的 ensure 悬挂：此窗口内绝不能看到 A 的数据
    let releaseB: (v: LspExternalRootSnapshotDto) => void = () => {};
    h.ensure.mockImplementation(
      (projectPath: string) =>
        new Promise<LspExternalRootSnapshotDto>((resolve) => {
          releaseB = () => resolve(snapshot(projectPath, 'B-GOROOT'));
        }),
    );
    rerender({ projectPath: '/b' });

    expect(rootLabels(result.current.model)).toEqual([]);

    await act(async () => {
      releaseB(snapshot('/b', 'B-GOROOT'));
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rootLabels(result.current.model)).toEqual(['B-GOROOT']);
  });

  it('语言集合变化同样换模型（不得混入旧语言根）', async () => {
    h.ensure.mockImplementation(async (projectPath: string, lid: string) =>
      snapshot(projectPath, `${lid}-root`),
    );

    const { result, rerender } = renderHook(
      (props: { languagesKey: string }) =>
        useExternalSnapshotModel({ projectPath: '/a', languagesKey: props.languagesKey }),
      { initialProps: { languagesKey: 'go' } },
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rootLabels(result.current.model)).toEqual(['go-root']);

    rerender({ languagesKey: 'rust' });
    expect(rootLabels(result.current.model)).toEqual([]);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rootLabels(result.current.model)).toEqual(['rust-root']);
  });

  it('项目切换后 rescan 不得把上一个项目的根并进来', async () => {
    h.ensure.mockImplementation(async (projectPath: string) =>
      snapshot(projectPath, projectPath === '/a' ? 'A-GOROOT' : 'B-GOROOT'),
    );
    h.refresh.mockImplementation(async (projectPath: string) =>
      snapshot(projectPath, projectPath === '/a' ? 'A-GOROOT' : 'B-RESCANNED'),
    );

    const { result, rerender } = renderHook(
      (props: { projectPath: string }) =>
        useExternalSnapshotModel({ projectPath: props.projectPath, languagesKey: 'go' }),
      { initialProps: { projectPath: '/a' } },
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rootLabels(result.current.model)).toEqual(['A-GOROOT']);

    rerender({ projectPath: '/b' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rootLabels(result.current.model)).toEqual(['B-GOROOT']);

    await act(async () => {
      await result.current.rescanAll();
    });
    // 关键：只剩 B 的根（A 的快照不能被合并）
    expect(rootLabels(result.current.model)).toEqual(['B-RESCANNED']);
  });
});
