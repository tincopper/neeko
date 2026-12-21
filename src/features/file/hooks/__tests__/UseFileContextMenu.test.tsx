import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import type { FileNode } from '@/shared/types';

import { useFileContextMenu } from '../useFileContextMenu';

const dirNode: FileNode = { name: 'src', path: 'src', is_dir: true, children: [] };
const htmlFileNode: FileNode = {
  name: 'index.html',
  path: 'index.html',
  is_dir: false,
  children: [],
};

type Params = Parameters<typeof useFileContextMenu>[0];

/** 构造一份完整可用的菜单参数（用例按需覆写） */
function makeParams(overrides: Partial<Params> = {}): Params {
  return {
    projectPath: '/demo',
    projectType: 'Local',
    onSelectFile: vi.fn(),
    onOpenInBrowser: vi.fn(),
    onOpenInSystemBrowser: vi.fn(),
    onRevealInExplorer: vi.fn(),
    onCreateFile: vi.fn(),
    onCreateDirectory: vi.fn(),
    onDeletePath: vi.fn(),
    onRenamePath: vi.fn(),
    startCreating: vi.fn(),
    startRenaming: vi.fn(),
    startDeleteConfirm: vi.fn(),
    copyToClipboard: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function buildMenu(node: FileNode, overrides: Partial<Params> = {}): ContextMenuItem[] {
  const params = makeParams(overrides);
  const { result } = renderHook(() => useFileContextMenu(params));
  return result.current(node);
}

/** 只取可点击项的 label（保持渲染顺序，忽略 separator） */
function labels(items: ContextMenuItem[]): string[] {
  return items.flatMap((item) => (item.separator === true ? [] : [item.label]));
}

describe('useFileContextMenu 菜单项顺序', () => {
  it('New File / New Folder 位于菜单最上面，其后紧跟分隔线', () => {
    const items = buildMenu(htmlFileNode);

    expect(labels(items).slice(0, 2)).toEqual(['New File', 'New Folder']);
    // 新建组与其余项之间有分组边界
    expect(items[2]).toEqual({ separator: true });
  });

  it('目录节点同样把新建项置顶（且无 Open in Editor）', () => {
    const items = buildMenu(dirNode);

    expect(labels(items).slice(0, 2)).toEqual(['New File', 'New Folder']);
    expect(items[2]).toEqual({ separator: true });
    expect(labels(items)).not.toContain('Open in Editor');
  });

  it('文件节点完整顺序：新建 → 打开 → 复制 → 定位 → 改名 → 删除', () => {
    const items = buildMenu(htmlFileNode);

    expect(labels(items)).toEqual([
      'New File',
      'New Folder',
      'Open in Editor',
      'Open in App Browser',
      'Open in System Browser',
      'Copy Path',
      'Copy Relative Path',
      'Reveal in File Manager',
      'Rename',
      'Delete',
    ]);
  });

  it('未提供新建回调时不出现新建项，菜单仍以非分隔线项开头', () => {
    const items = buildMenu(htmlFileNode, {
      onCreateFile: undefined,
      onCreateDirectory: undefined,
    });

    expect(labels(items)).not.toContain('New File');
    expect(labels(items)).not.toContain('New Folder');
    expect(items[0]).not.toEqual({ separator: true });
  });

  it('新建项的目标目录：目录节点取自身，文件节点取所在目录', () => {
    const startCreating = vi.fn();
    const dirItems = buildMenu(dirNode, { startCreating });
    const dirNewFile = dirItems.find(
      (i) => i.separator !== true && i.label === 'New File',
    ) as Extract<ContextMenuItem, { label: string }>;
    dirNewFile.action();
    expect(startCreating).toHaveBeenCalledWith('src', 'file');

    const startCreatingFile = vi.fn();
    const fileItems = buildMenu(
      { name: 'a.ts', path: 'src/a.ts', is_dir: false, children: [] },
      { startCreating: startCreatingFile },
    );
    const fileNewFile = fileItems.find(
      (i) => i.separator !== true && i.label === 'New File',
    ) as Extract<ContextMenuItem, { label: string }>;
    fileNewFile.action();
    expect(startCreatingFile).toHaveBeenCalledWith('src', 'file');
  });
});
