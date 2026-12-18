import React, { useCallback, useEffect, useRef } from 'react';

import { GitStatusBadge } from '@/shared/components/GitStatusBadge';
import { ChevronRight, Library } from '@/shared/components/icons';
import type { FileTreeViewNode } from '@/shared/types';
import { fileIconSrc } from '@/shared/utils/fileIcons';
import {
  statusToBadgePresentation,
  statusToNameColorClass,
} from '@/shared/utils/gitFileDecoration';

import { setDragFile } from '../hooks/useFileDrop';
import { disposeDragGhost, setDragGhost } from '../utils/dragGhost';
import { ROW_HEIGHT_CSS } from '../utils/fileTreeRowHeight';

import ExternalDownloadButton from './ExternalDownloadButton';
import { areFileTreeRowPropsEqual } from './fileTreeRowProps';
import type { FileTreeRowProps } from './fileTreeRowProps';
import InlineNameInput from './InlineNameInput';

/** 行图标 URL（JSX 与拖影共用）：目录用展开/折叠文件夹，文件用 fileIconSrc。 */
function nodeIconSrc(node: FileTreeViewNode): string {
  return node.is_dir
    ? `/icons/${node.is_expanded ? '_folder_open' : '_folder'}.svg`
    : fileIconSrc(node.name);
}

/**
 * 文件树单行组件（S4 虚拟化）：无递归——可见行由 FilesPanel 经
 * flattenFileTreeView 摊平后交给 VirtualList 窗口化渲染，本组件只渲染一行
 * （node / renaming / creating 三种行）。git 状态与视图状态由组装期盖章在
 * node 上（S3），名字色经 statusToNameColorClass 派生。
 *
 * ## 状态表达：名字色（未高亮）+ 行尾徽标（恒显）
 *
 * 名字色承载 git 状态（JetBrains 习惯），但**高亮行（选中/激活）不保留状态色** ——
 * `--bg-selected` 是不透明浅表面，会把中等亮度彩色文字吃掉一截（判据与数据见
 * `statusToNameColorClass` 注释）。高亮时状态改由行尾徽标承担（VS Code 做法）。
 * 徽标恒显而非仅高亮时显 —— 后者会让“选中才能看到状态”成为一个隐性交互。
 *
 * **目录行同样带徽标**：目录也携带聚合状态（`buildFolderSummaryMap`），
 * 若只在文件行渲染，选中目录时状态就彻底没有出口了。
 *
 * 徽标渲染统一走 `GitStatusBadge`（与 PR 变更树 / diff 文件头共用同一个口径）。
 *
 * 渲染隔离由 areFileTreeRowPropsEqual（子树指纹）承担，见 fileTreeRowProps.ts。
 */
function FileTreeRow({
  row,
  projectId,
  onSelectFile,
  onToggleDir,
  onRetryDir,
  onContextMenu,
  onSelectNode,
  onCreatingValueChange,
  onCreatingSubmit,
  onCreatingCancel,
  onRenamingChange,
  onRenamingSubmit,
  onRenamingCancel,
}: FileTreeRowProps) {
  const { node, depth } = row;
  const isExpanded = node.is_expanded === true;
  const isActive = node.is_active === true;
  const isSelected = node.is_selected === true;
  /** 行是否有背景高亮（选中或激活）——名字色与底色共用这一个判据 */
  const isHighlighted = isActive || isSelected;
  const isLoadingChildren = node.dir_state === 'loading';
  const isLoadError = node.dir_state === 'error';
  const indent = 4 + depth * 12;

  // 定位联动：选中行滚动到可见（虚拟化下的可靠定位由 FilesPanel 的
  // scrollToIndex 承担；本 effect 兜底行已挂载时的精确定位）。
  const nodeRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (isSelected) {
      nodeRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [isSelected, node.path]);

  const external = node.external;
  const isDisabledExternal = external?.disabled === true;
  // 「本身是归档」的库文件（Maven 的 `.jar`，IDEA 的 jar 模型）：`is_dir` 仍为 false，
  // 但行要渲染展开箭头，且**点击是展开**（而不是把 jar 当文本打开 —— 那是二进制）。
  const isExpandableArchive = !node.is_dir && external?.expandable === true;
  // 无源码 jar：行尾挂下载图标（IDEA 的 Download Sources），点行本身无动作。
  const isDownloadSources = external?.downloadSources === true;
  const isDownloading = external?.downloading === true;

  const handleClick = useCallback(() => {
    // 不可用根：禁用态，不可展开也不触发打开。
    if (isDisabledExternal) return;
    onSelectNode?.(node.path, node.is_dir);
    // 无源码 jar：行本身不承载动作（下载由行尾图标触发，见 ExternalDownloadButton）。
    if (isDownloadSources) return;
    if (node.is_dir || isExpandableArchive) {
      onToggleDir(node.path);
    } else {
      onSelectFile(node.path);
    }
  }, [
    isDisabledExternal,
    isExpandableArchive,
    isDownloadSources,
    node.is_dir,
    node.path,
    onSelectFile,
    onToggleDir,
    onSelectNode,
  ]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onContextMenu?.({ x: e.clientX, y: e.clientY }, node);
    },
    [node, onContextMenu],
  );

  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      // 外部库节点不可拖入工作区（只读合成子树，不参与工作区变更类操作）。
      if (!projectId || node.external) return;
      e.dataTransfer.effectAllowed = 'copy';
      setDragFile(node.path, projectId);
      // 自定义拖影（去 chevron 等行内 UI 装饰），图标尺寸与行内一致
      setDragGhost(e.dataTransfer, {
        iconUrl: nodeIconSrc(node),
        label: node.name,
        iconSize: node.is_dir ? 16 : 14,
      });
    },
    [projectId, node],
  );

  if (row.kind === 'renaming') {
    return (
      <InlineNameInput
        kind={node.is_dir ? 'dir' : 'file'}
        value={node.renaming_name ?? ''}
        onChange={onRenamingChange}
        onSubmit={onRenamingSubmit}
        onCancel={onRenamingCancel}
        indent={indent}
        selectOnMount
        commitOnBlur
      />
    );
  }

  if (row.kind === 'creating') {
    return (
      <InlineNameInput
        kind={node.creating_input?.kind ?? 'file'}
        value={node.creating_input?.value ?? ''}
        onChange={onCreatingValueChange}
        onSubmit={onCreatingSubmit}
        onCancel={onCreatingCancel}
        indent={4 + (depth + 1) * 12}
      />
    );
  }

  // 装饰色：优先级链（高亮 > 状态 > 忽略 > 默认）单处收敛在 gitFileDecoration
  const nameColorClass = statusToNameColorClass(
    node.git_status,
    node.is_ignored === true,
    isHighlighted,
  );
  const statusBadge = statusToBadgePresentation(node.git_status);

  return (
    <div
      ref={nodeRef}
      role="treeitem"
      tabIndex={-1}
      aria-selected={isHighlighted}
      data-active={isActive || undefined}
      data-selected={isSelected || undefined}
      className={`flex items-center gap-1 pr-2 text-[var(--font-size)] cursor-pointer rounded select-none min-w-0 ${
        isHighlighted ? 'bg-bg-selected' : 'hover:bg-bg-hover'
      }`}
      // **确定行高**（不是 py 撑开）：虚拟列表的 `estimateSize` 必须与实际高度一致，
      // 否则在 `measureElement` 修正前会按估计值排 translateY ⇒ 行重叠渲染。
      // 高度表达式来自 `utils/fileTreeRowHeight`（与 estimateSize 同一份定义）。
      style={{ paddingLeft: indent, height: ROW_HEIGHT_CSS }}
      draggable={!!projectId && !node.external}
      onDragStart={handleDragStart}
      onDragEnd={disposeDragGhost}
      onClick={(e) => {
        // 阻止冒泡到树容器：容器空白点击才选中项目根，节点点击只选中自身
        e.stopPropagation();
        handleClick();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleClick();
        }
      }}
      onContextMenu={handleContextMenu}
      title={external?.hint ?? node.path}
    >
      {node.is_dir ? (
        <>
          {isDisabledExternal ? (
            <span className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <ChevronRight
              className={`w-3.5 h-3.5 shrink-0 text-text-muted transition-transform duration-150 ${
                isExpanded ? 'rotate-90' : ''
              }`}
            />
          )}
          {external?.syntheticRoot ? (
            <Library className="w-4 h-4 shrink-0 text-accent-blue" aria-hidden="true" />
          ) : (
            <img
              className="w-4 h-4 shrink-0 block"
              src={nodeIconSrc(node)}
              alt=""
              width={16}
              height={16}
            />
          )}
          <span
            className={`flex-1 font-medium truncate ${
              isDisabledExternal ? 'text-text-muted' : nameColorClass
            }`}
          >
            {node.name}
          </span>
          {external?.count != null && (
            <span className="shrink-0 text-[10px] text-text-muted">{external.count}</span>
          )}
          {statusBadge && <GitStatusBadge badge={statusBadge.badge} chip={statusBadge.chip} />}
          {node.is_truncated && (
            <span
              className="shrink-0 text-text-muted ml-1"
              title="目录条目过多，已截断显示"
              aria-label={`目录 ${node.name} 条目已截断`}
            >
              …
            </span>
          )}
          {isLoadingChildren && (
            <span className="shrink-0 w-3 h-3 rounded-full border border-text-muted border-t-transparent animate-spin ml-1" />
          )}
          {isLoadError && (
            <button
              type="button"
              className="w-2 h-2 rounded-full bg-accent-red ml-1 p-0 border-0 cursor-pointer"
              title="加载失败，点击重试"
              aria-label={`重新加载 ${node.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onRetryDir?.(node.path);
              }}
            />
          )}
        </>
      ) : (
        <>
          {isExpandableArchive ? (
            <ChevronRight
              className={`w-3.5 h-3.5 shrink-0 text-text-muted transition-transform duration-150 ${
                isExpanded ? 'rotate-90' : ''
              }`}
            />
          ) : (
            <span className="w-3.5 h-3.5 shrink-0" />
          )}
          <img
            className="w-3.5 h-3.5 shrink-0 block"
            src={fileIconSrc(node.name)}
            alt=""
            width={14}
            height={14}
          />
          <span className={`flex-1 truncate ${isActive ? 'font-medium ' : ''}${nameColorClass}`}>
            {node.name}
          </span>
          {isDownloadSources && (
            <ExternalDownloadButton
              hint={external?.downloadHint}
              downloading={isDownloading}
              onDownload={() => onSelectFile(node.path)}
            />
          )}
          {statusBadge && <GitStatusBadge badge={statusBadge.badge} chip={statusBadge.chip} />}
        </>
      )}
    </div>
  );
}

export default React.memo(FileTreeRow, areFileTreeRowPropsEqual);
