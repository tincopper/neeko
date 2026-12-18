/* eslint-disable check-file/filename-naming-convention -- hook 测试与受测 hook 同名（项目既有形态） */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileNode } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

const h = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  external: {
    rows: [],
    hasExternal: (p: string) => p.startsWith('extlib:') || p.startsWith('/usr/local/go'),
    getMeta: vi.fn(),
    select: vi.fn(),
    clearSelection: vi.fn(),
    toggle: vi.fn(),
    retry: vi.fn(),
    reload: vi.fn(),
    rescan: vi.fn(),
    rescanAll: vi.fn(),
    openFile: vi.fn(),
  },
}));

vi.mock('@/shared/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => h.copyToClipboard,
}));

vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: (selector: (s: { projects: unknown[] }) => unknown) =>
    selector({ projects: [{ id: 'proj-1', path: '/repo' }] }),
}));

vi.mock('../useExternalLibrariesTree', () => ({
  useExternalLibrariesTree: () => h.external,
}));

import { useFilesPanelExternalTree } from '../useFilesPanelExternalTree';

const PROJECT_ID = 'proj-1' as ProjectId;

function setup() {
  const onContextMenu = vi.fn();
  const view = renderHook(() =>
    useFilesPanelExternalTree({
      projectId: PROJECT_ID,
      projectPath: '/repo',
      dirs: {},
      rows: [],
      onSelectFile: vi.fn(),
      onSelectNode: vi.fn(),
      onToggleDir: vi.fn(),
      onRetryDir: vi.fn(),
      onContextMenu,
      projectType: 'Local',
    }),
  );
  return { view, onContextMenu };
}

function node(path: string, isDir = true): FileNode {
  return { name: path.split('/').pop() ?? path, path, is_dir: isDir, children: [] };
}

describe('useFilesPanelExternalTree — 右键菜单分流', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.external.getMeta.mockReturnValue({
      languageId: 'go',
      rootPath: '/usr/local/go/src',
      id: '/usr/local/go/src',
      origin: { kind: 'sdkStdlib', label: 'GOROOT', rootPath: '/usr/local/go/src' },
      kind: 'library',
      disabled: false,
    });
  });

  it('工作区节点仍走工作区菜单（不被外部菜单接管）', () => {
    const { view, onContextMenu } = setup();
    act(() => {
      view.result.current.onContextMenu({ x: 1, y: 2 }, node('src/main.go', false));
    });
    expect(onContextMenu).toHaveBeenCalledWith(
      { x: 1, y: 2 },
      expect.objectContaining({ path: 'src/main.go' }),
    );
    expect(view.result.current.externalMenu).toBeNull();
  });

  it('外部节点打开 IDEA 式只读菜单（有重新探测，无新建/重命名/删除）', () => {
    const { view, onContextMenu } = setup();
    act(() => {
      view.result.current.onContextMenu({ x: 1, y: 2 }, node('/usr/local/go/src'));
    });
    expect(onContextMenu).not.toHaveBeenCalled();
    const labels = (view.result.current.externalMenu?.items ?? []).map((item) =>
      'separator' in item && item.separator ? '---' : item.label,
    );
    expect(labels).toContain('Rescan Toolchain');
    expect(labels).toContain('Reload');
    for (const forbidden of ['New File', 'New Folder', 'Rename', 'Delete']) {
      expect(labels).not.toContain(forbidden);
    }
  });

  it('外部菜单的 Rescan 动作路由到外部树（不触碰工作区）', () => {
    const { view } = setup();
    act(() => {
      view.result.current.onContextMenu({ x: 1, y: 2 }, node('/usr/local/go/src'));
    });
    const rescanItem = view.result.current.externalMenu?.items.find(
      (item) => !('separator' in item && item.separator) && item.label === 'Rescan Toolchain',
    ) as { action: () => void } | undefined;
    act(() => rescanItem?.action());
    expect(h.external.rescan).toHaveBeenCalledWith('/usr/local/go/src');
  });

  it('顶层 External Libraries 节点给「全部重新探测」', () => {
    const { view } = setup();
    act(() => {
      view.result.current.onContextMenu({ x: 1, y: 2 }, node('extlib:root'));
    });
    const labels = (view.result.current.externalMenu?.items ?? []).map((item) =>
      'separator' in item && item.separator ? '---' : item.label,
    );
    expect(labels).toEqual(['Rescan Toolchains']);
  });

  it('closeExternalMenu 收起外部菜单', () => {
    const { view } = setup();
    act(() => {
      view.result.current.onContextMenu({ x: 1, y: 2 }, node('/usr/local/go/src'));
    });
    expect(view.result.current.externalMenu).not.toBeNull();
    act(() => view.result.current.closeExternalMenu());
    expect(view.result.current.externalMenu).toBeNull();
  });
});
