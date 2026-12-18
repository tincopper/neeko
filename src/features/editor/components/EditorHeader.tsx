import type { EditorView } from '@codemirror/view';
import React, { useMemo, useRef } from 'react';

import { cn } from '@/lib/utils';
import { Eye, FileCode, Globe, ExternalLink, Languages, Search } from '@/shared/components/icons';
import type { FileOrigin } from '@/shared/types';
import { fileIconSrc } from '@/shared/utils/fileIcons';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useBreadcrumbSegments } from '../hooks/useBreadcrumbSegments';
import type { PreviewMode } from '../types';

import CommentTranslationButton from './CommentTranslationButton';

interface EditorHeaderProps {
  /** 文件路径（可绝对或相对项目根，兼容本地/WSL/SSH） */
  filePath: string;
  /** 项目根路径，用于相对面包屑显示 */
  projectPath: string | null;
  /** 外部文件来源标识（仅展示：chip + 面包屑根段；项目内文件无）。 */
  origin?: FileOrigin | null;
  /** 未保存状态（脏点 ●） */
  isDirty: boolean;
  isMd: boolean;
  isHtml: boolean;
  isSvg: boolean;
  isJson: boolean;
  previewMode: PreviewMode;
  onTogglePreview: () => void;
  /** 可翻译文件（md/html/txt）：渲染三段式视图切换（Source | Preview | AI 译文） */
  translatable?: boolean;
  onViewModeChange?: (mode: PreviewMode) => void;
  onOpenInBrowser?: () => void;
  onOpenInSystemBrowser?: () => void;
  canOpenInBrowser?: boolean;
  /** 页内内容搜索（打开 CodeMirror 查找面板） */
  onSearch?: () => void;
  /**
   * 注释翻译入口所需的位置信息（`null` = 不显示按钮）。
   *
   * 只有这三样 —— 翻译状态机与配置读取由 `CommentTranslationButton` 自己持有，
   * 本组件不为它新增任何状态（两者都贴着 300 行 ratchet 红线）。
   */
  commentTranslation?: {
    projectId: ProjectId;
    editorViewRef: React.MutableRefObject<EditorView | null>;
    content: string;
  } | null;
}

/** 项目根目录图标 */
const FOLDER_ICON = '/icons/_folder.svg';

/**
 * 编辑器头部：VS Code / IDEA 风格面包屑 + 按钮栏（搜索 / AI / 上下文操作）。
 * Save 已移除（Ctrl+S 快捷键 + 脏点 ● 承担提示职责）。
 */
function EditorHeader({
  filePath,
  projectPath,
  origin = null,
  isDirty,
  isMd,
  isHtml,
  isSvg,
  isJson,
  previewMode,
  onTogglePreview,
  translatable = false,
  onViewModeChange,
  onOpenInBrowser,
  onOpenInSystemBrowser,
  canOpenInBrowser,
  onSearch,
  commentTranslation,
}: EditorHeaderProps) {
  const crumbRef = useRef<HTMLDivElement>(null);
  const originRoot = useMemo(
    () => (origin ? { rootPath: origin.rootPath, label: origin.label } : null),
    [origin],
  );
  const { items, segments } = useBreadcrumbSegments(
    filePath,
    projectPath,
    crumbRef,
    isDirty,
    originRoot,
  );

  // 完整绝对路径（tooltip），文件已为绝对时原样，否则拼项目根
  const fullPath = useMemo(() => {
    if (!filePath) return '';
    if (/^\/|[A-Za-z]:[\\/]/.test(filePath)) return filePath;
    if (!projectPath) return filePath;
    return `${projectPath.replace(/[/\\]+$/, '')}/${filePath.replace(/^[/\\]+/, '')}`;
  }, [filePath, projectPath]);

  const fileIcon = useMemo(
    () => (segments.fileName ? fileIconSrc(segments.fileName) : undefined),
    [segments.fileName],
  );

  return (
    <div className="flex items-center gap-2 px-3 py-1 border-b border-border/20 bg-bg-secondary/50">
      {/* 面包屑（VS Code / IDEA 风格） */}
      <div
        ref={crumbRef}
        title={fullPath}
        className="flex-1 flex items-center gap-0.5 text-xs min-w-0 overflow-hidden"
      >
        {items.map((item, i) => (
          <React.Fragment key={`${item.kind}-${i}`}>
            {i > 0 && (
              <span className="shrink-0 opacity-40 select-none" aria-hidden="true">
                ›
              </span>
            )}
            <span
              className={cn(
                'flex items-center gap-1 px-1 rounded shrink-0 whitespace-nowrap select-none',
                item.kind === 'root' && 'text-text-muted',
                item.kind === 'dir' &&
                  'text-text-secondary hover:bg-bg-hover hover:text-text-primary cursor-pointer',
                item.kind === 'more' && 'text-text-muted cursor-pointer',
                item.kind === 'file' && 'text-text-primary font-medium',
              )}
              title={
                item.kind === 'more'
                  ? '中间目录已折叠，完整路径见悬停提示'
                  : item.kind === 'file'
                    ? fullPath
                    : undefined
              }
            >
              {item.kind === 'root' && (
                <img
                  src={FOLDER_ICON}
                  alt=""
                  className="w-3.5 h-3.5 object-contain"
                  draggable={false}
                />
              )}
              {item.kind === 'file' && fileIcon && (
                <img
                  src={fileIcon}
                  alt=""
                  className="w-3.5 h-3.5 object-contain"
                  draggable={false}
                />
              )}
              <span className="truncate">{item.text}</span>
            </span>
          </React.Fragment>
        ))}
        {isDirty && (
          <span
            className="ml-1 text-accent-yellow shrink-0 select-none"
            title="未保存修改（Ctrl+S 保存）"
          >
            ●
          </span>
        )}
      </div>

      {/* 外部文件来源 chip（子任务 2）：label + tooltip（根路径 + 完整文件路径） */}
      {origin && (
        <span
          className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-bg-hover text-text-secondary"
          title={`${origin.rootPath}\n${fullPath}`}
          data-testid="editor-origin-chip"
        >
          {origin.label}
        </span>
      )}

      {/* 按钮栏：纯图标 + hover tooltip 显示文字 */}
      <div className="flex items-center gap-1 shrink-0">
        {onSearch && (
          <button
            className="tb-icon-btn w-6 h-6 rounded-md flex items-center justify-center text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
            onClick={onSearch}
            title="查找（页内搜索，Ctrl+F）"
            aria-label="查找（页内搜索）"
          >
            <Search size={14} />
          </button>
        )}

        {commentTranslation && (
          <CommentTranslationButton
            filePath={filePath}
            projectId={commentTranslation.projectId}
            editorViewRef={commentTranslation.editorViewRef}
            content={commentTranslation.content}
          />
        )}

        {/* Markdown / HTML / SVG / JSON preview toggle；可翻译文件为三段式视图切换（图标按钮） */}
        {(isMd || isHtml || isSvg || isJson || translatable) &&
          (translatable && onViewModeChange ? (
            <>
              {(
                [
                  ['source', 'Source', <FileCode key="i" size={14} />],
                  ['preview', 'Preview', <Eye key="i" size={14} />],
                  ['translate', 'Translate', <Languages key="i" size={14} />],
                ] as const
              ).map(([mode, label, icon]) => (
                <button
                  key={mode}
                  className={cn(
                    'tb-icon-btn w-6 h-6 rounded-md flex items-center justify-center transition-colors',
                    previewMode === mode
                      ? 'bg-bg-selected text-text-primary'
                      : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                  )}
                  onClick={() => onViewModeChange(mode)}
                  title={label}
                  aria-label={label}
                  aria-pressed={previewMode === mode}
                >
                  {icon}
                </button>
              ))}
            </>
          ) : (
            <button
              className="tb-icon-btn w-6 h-6 rounded-md flex items-center justify-center text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
              onClick={onTogglePreview}
              title={previewMode === 'preview' ? '切换到源码' : '切换预览'}
              aria-label="切换预览/源码"
            >
              {previewMode === 'preview' ? <FileCode size={14} /> : <Eye size={14} />}
            </button>
          ))}

        {/* HTML: Open in Browser Panel */}
        {isHtml && canOpenInBrowser && (
          <button
            className="tb-icon-btn w-6 h-6 rounded-md flex items-center justify-center text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
            onClick={onOpenInBrowser}
            title="浏览器面板打开"
            aria-label="浏览器面板打开"
          >
            <Globe size={14} />
          </button>
        )}

        {/* HTML: Open in System Browser */}
        {isHtml && canOpenInBrowser && onOpenInSystemBrowser && (
          <button
            className="tb-icon-btn w-6 h-6 rounded-md flex items-center justify-center text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
            onClick={onOpenInSystemBrowser}
            title="系统浏览器打开"
            aria-label="系统浏览器打开"
          >
            <ExternalLink size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

export default React.memo(EditorHeader);
