import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { FileTreeViewNode } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import FileTreeRow from '../FileTreeRow';

function renderRow(
  node: FileTreeViewNode,
  handlers: {
    onSelectFile?: (p: string) => void;
    onToggleDir?: (p: string) => void;
    onSelectNode?: (p: string, isDir: boolean) => void;
    onRetryDir?: (p: string) => void;
  } = {},
) {
  return render(
    <FileTreeRow
      row={{ kind: 'node', node, depth: 1 }}
      projectId={'proj-1' as ProjectId}
      onSelectFile={handlers.onSelectFile ?? vi.fn()}
      onToggleDir={handlers.onToggleDir ?? vi.fn()}
      onRetryDir={handlers.onRetryDir ?? vi.fn()}
      onSelectNode={handlers.onSelectNode ?? vi.fn()}
    />,
  );
}

describe('FileTreeRow — External Libraries 合成行（子任务 4）', () => {
  it('顶层 External Libraries 行渲染库图标与计数，点击触发展开', () => {
    const onToggleDir = vi.fn();
    renderRow(
      {
        name: 'External Libraries',
        path: 'extlib:root',
        is_dir: true,
        children: [],
        external: { syntheticRoot: true, count: 5 },
      },
      { onToggleDir },
    );

    const row = screen.getByRole('treeitem');
    expect(row).toHaveTextContent('External Libraries');
    expect(row).toHaveTextContent('5');
    fireEvent.click(row);
    expect(onToggleDir).toHaveBeenCalledWith('extlib:root');
  });

  it('库根行只渲染 label（不再渲染 SdkStdlib/DependencyCache 分类徽标），点击触发懒加载', () => {
    const onToggleDir = vi.fn();
    renderRow(
      {
        name: 'GOROOT',
        path: '/usr/local/go/src',
        is_dir: true,
        children: [],
        external: { label: 'Go 1.22.3' },
      },
      { onToggleDir },
    );

    const row = screen.getByRole('treeitem');
    expect(row).toHaveTextContent('GOROOT');
    // 分类徽标已删除（SdkStdlib / DependencyCache / Archive 都不再出现）
    expect(row).not.toHaveTextContent('SdkStdlib');
    expect(row).not.toHaveTextContent('DependencyCache');
    expect(row).not.toHaveTextContent('Archive');
    fireEvent.click(row);
    expect(onToggleDir).toHaveBeenCalledWith('/usr/local/go/src');
  });

  it('不可用根禁用态显示 hint 且不可展开', () => {
    const onToggleDir = vi.fn();
    const onSelectNode = vi.fn();
    renderRow(
      {
        name: 'rust stdlib',
        path: '/rust/library',
        is_dir: true,
        children: [],
        external: {
          label: 'Rust',
          disabled: true,
          hint: 'rustup component add rust-src',
        },
      },
      { onToggleDir, onSelectNode },
    );

    const row = screen.getByRole('treeitem');
    // hint 只进 tooltip（行上不铺文案），仍保持禁用
    expect(row).toHaveAttribute('title', 'rustup component add rust-src');
    fireEvent.click(row);
    expect(onToggleDir).not.toHaveBeenCalled();
    expect(onSelectNode).not.toHaveBeenCalled();
  });

  it('外部文件行不显示「只读」文字，点击触发打开（只读由打开的 tab 承担）', () => {
    const onSelectFile = vi.fn();
    renderRow(
      {
        name: 'print.go',
        path: '/usr/local/go/src/fmt/print.go',
        is_dir: false,
        children: [],
        external: { readOnly: true },
      },
      { onSelectFile },
    );

    const row = screen.getByRole('treeitem');
    expect(row).toHaveTextContent('print.go');
    expect(row).not.toHaveTextContent('只读');
    fireEvent.click(row);
    expect(onSelectFile).toHaveBeenCalledWith('/usr/local/go/src/fmt/print.go');
  });

  it('外部行不可拖拽（不参与拖入工作区）', () => {
    renderRow({
      name: 'print.go',
      path: '/usr/local/go/src/fmt/print.go',
      is_dir: false,
      children: [],
      external: { readOnly: true },
    });
    expect(screen.getByRole('treeitem')).toHaveAttribute('draggable', 'false');
  });

  it('归档模块行禁用（不再渲染 jar 徽标）', () => {
    const onToggleDir = vi.fn();
    renderRow(
      {
        name: 'java.base',
        path: 'extlib:archive:/jdk/lib/src.zip:java.base',
        is_dir: true,
        children: [],
        external: { disabled: true, hint: 'Archive module browsing is not available yet' },
      },
      { onToggleDir },
    );

    const row = screen.getByRole('treeitem');
    expect(row).toHaveTextContent('java.base');
    // 行尾不再有 `jar` 徽标
    expect(row).not.toHaveTextContent('jar');
    fireEvent.click(row);
    expect(onToggleDir).not.toHaveBeenCalled();
  });

  it('可展开归档文件（.jar）渲染展开箭头，点击是展开而非当文本打开', () => {
    const onToggleDir = vi.fn();
    const onSelectFile = vi.fn();
    renderRow(
      {
        name: 'demo-1.0.jar',
        path: '/home/u/.m2/repository/com/example/demo-1.0.jar',
        is_dir: false,
        children: [],
        external: { expandable: true },
      },
      { onToggleDir, onSelectFile },
    );

    const row = screen.getByRole('treeitem');
    fireEvent.click(row);
    // jar 是二进制库：点击展开，不把 jar 当源码打开
    expect(onToggleDir).toHaveBeenCalledWith('/home/u/.m2/repository/com/example/demo-1.0.jar');
    expect(onSelectFile).not.toHaveBeenCalled();
  });

  it('无源码 jar 行尾显示 download 图标，hover 提示文件名，点击只触发下载不触发展开', () => {
    const onSelectFile = vi.fn();
    const onToggleDir = vi.fn();
    renderRow(
      {
        name: 'demo-1.0.jar',
        path: '/home/u/.m2/repository/com/example/demo-1.0.jar',
        is_dir: false,
        children: [],
        external: {
          downloadSources: true,
          downloadHint: 'Download demo-1.0-sources.jar',
        },
      },
      { onSelectFile, onToggleDir },
    );

    // 行本身不再显示任何「download them」之类文案（行名就是 jar 文件名）
    const row = screen.getByRole('treeitem');
    expect(row).toHaveTextContent('demo-1.0.jar');
    expect(row).not.toHaveTextContent(/download/i);

    // 图标按钮：hover 提示带具体文件名
    const button = screen.getByRole('button', { name: 'Download demo-1.0-sources.jar' });
    expect(button).toBeInTheDocument();

    fireEvent.click(button);
    expect(onSelectFile).toHaveBeenCalledWith('/home/u/.m2/repository/com/example/demo-1.0.jar');
    // 点图标不应展开 / 收起
    expect(onToggleDir).not.toHaveBeenCalled();

    // 点行本身（非图标）不触发下载（无源码 jar 没有可展开内容）
    onSelectFile.mockClear();
    fireEvent.click(row);
    expect(onSelectFile).not.toHaveBeenCalled();
    expect(onToggleDir).not.toHaveBeenCalled();
  });

  it('下载中：图标变为 spinner 且按钮禁用（防重复点击）', () => {
    renderRow(
      {
        name: 'demo-1.0.jar',
        path: '/home/u/.m2/repository/com/example/demo-1.0.jar',
        is_dir: false,
        children: [],
        external: { downloadSources: true, downloading: true },
      },
      {},
    );
    const button = screen.getByRole('button');
    expect(button).toBeDisabled();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});
