import type { KeyboardEvent, MouseEvent, RefObject } from 'react';

import type { CommitDetail, CommitEntry, CommitFileChange } from '@/features/git/types';
import { cn } from '@/lib/utils';
import { Copy, MoreHorizontal } from '@/shared/components/icons';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';

import { CommitExpandPanel } from './CommitExpandPanel';
import {
  formatAbsoluteTime,
  formatRefs,
  formatRefsList,
  formatRelativeTime,
  parseCommitMessage,
  refStyle,
  splitHighlight,
  typeStyle,
} from './commitListUtils';
import { CommitRowMenu } from './CommitRowMenu';
import { ROW_HEIGHT } from './virtualScroll';

export interface CommitListItemProps {
  commit: CommitEntry;
  /** 该行文字左内边距：rowMaxX[rowIdx] + TEXT_AFTER_DOT_GAP（组合层计算） */
  textLeft: number;
  /** 搜索关键词（非空时高亮命中片段，VS Code 搜索结果风格） */
  searchQuery?: string;
  isSelected: boolean;
  isExpanded: boolean;
  isHovered: boolean;
  onHoveredChange: (hash: string | null) => void;
  onSelectCommit: (hash: string) => void;
  detail: CommitDetail | null;
  files: CommitFileChange[];
  detailLoading: boolean;
  detailError: string | null;
  focusedFileIndex?: number;
  /** useExpandPanel 测量用（ref drilling） */
  expandRef: RefObject<HTMLDivElement>;
  onOpenDiff: (filePath: string) => void;
  onPinFile: (filePath: string) => void;
  /** 本行菜单是否打开（组合层 isMenuOpen(commit.hash)） */
  menuOpen: boolean;
  menuRef: RefObject<HTMLDivElement>;
  onToggleMenu: () => void;
}

/** 搜索命中片段高亮（VS Code 搜索结果风格；保留原文大小写）。 */
function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = splitHighlight(text, query);
  if (segments.length === 1 && !segments[0].match) return <>{text}</>;
  return (
    <>
      {segments.map((seg, i) =>
        seg.match ? (
          <mark
            key={i}
            data-testid="search-match"
            className="bg-accent-yellow/30 text-text-primary rounded-sm"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

/**
 * 单条 commit 行（data-in, events-out；复制反馈经共享 hook 处理）。
 * dot 由 CommitGraph 绘制；hover 状态由组合层持有并下传。
 */
export function CommitListItem({
  commit,
  textLeft,
  searchQuery = '',
  isSelected,
  isExpanded,
  isHovered,
  onHoveredChange,
  onSelectCommit,
  detail,
  files,
  detailLoading,
  detailError,
  focusedFileIndex = -1,
  expandRef,
  onOpenDiff,
  onPinFile,
  menuOpen,
  menuRef,
  onToggleMenu,
}: CommitListItemProps) {
  const { type, scope, subject, header } = parseCommitMessage(commit.message);
  const refs = commit.refs_list?.length
    ? formatRefsList(commit.refs_list)
    : commit.refs
      ? formatRefs(commit.refs)
      : null;
  const refPillStyle = refs?.kind ? refStyle(refs.kind) : 'bg-accent-yellow/10 text-accent-yellow';
  const absTime = formatAbsoluteTime(commit.timestamp);
  const relTime = formatRelativeTime(commit.timestamp);
  const copyToClipboard = useCopyToClipboard();

  const handleRowClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('.commit-expand')) return;
    onSelectCommit(commit.hash);
  };

  return (
    <div className="relative min-w-0">
      <div
        role="button"
        tabIndex={0}
        data-testid="commit-row"
        className={cn(
          'relative z-10 flex flex-col justify-center pr-2 cursor-pointer group transition-colors duration-100 min-w-0',
          // Hover/selection 只在 commit 行——不含下方展开面板
          isExpanded
            ? 'bg-bg-selected'
            : isSelected
              ? 'bg-bg-selected/70'
              : isHovered
                ? 'bg-bg-hover'
                : undefined,
        )}
        style={{ height: ROW_HEIGHT, paddingLeft: textLeft }}
        onMouseEnter={() => onHoveredChange(commit.hash)}
        onMouseLeave={() => onHoveredChange(null)}
        onClick={handleRowClick}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectCommit(commit.hash);
          }
        }}
      >
        <div className="flex items-center gap-1 min-w-0">
          {type ? (
            <span
              className={cn(
                'shrink-0 max-w-[10rem] truncate text-[calc(var(--font-size)-3px)] font-medium px-1 py-px rounded leading-none',
                typeStyle(type),
              )}
              title={scope ? `${type}(${scope})` : type}
            >
              <HighlightedText text={scope ? `${type}(${scope})` : type} query={searchQuery} />
            </span>
          ) : null}
          <span
            className="flex-1 truncate text-[var(--font-size)] text-text-primary leading-tight"
            title={header}
          >
            <HighlightedText text={subject} query={searchQuery} />
          </span>
          <button
            type="button"
            className="p-0.5 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover opacity-0 group-hover:opacity-100 shrink-0 transition-opacity duration-100"
            title="Copy full hash"
            onClick={(e) => {
              e.stopPropagation();
              void copyToClipboard(commit.hash, 'commit hash');
            }}
          >
            <Copy size={10} />
          </button>
          <button
            type="button"
            className="p-0.5 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover opacity-0 group-hover:opacity-100 shrink-0 transition-opacity duration-100"
            title="More actions"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMenu();
            }}
          >
            <MoreHorizontal size={10} />
          </button>
        </div>
        <div className="flex items-center gap-1 min-w-0 mt-0.5">
          <span
            className="text-[calc(var(--font-size)-2px)] text-text-muted truncate leading-tight"
            style={{ maxWidth: 72 }}
            title={commit.author}
          >
            <HighlightedText text={commit.author} query={searchQuery} />
          </span>
          <span className="text-[calc(var(--font-size)-2px)] text-text-muted shrink-0 leading-tight">
            ·
          </span>
          <span
            className="text-[calc(var(--font-size)-2px)] text-text-muted shrink-0 leading-tight"
            title={absTime}
          >
            {relTime}
          </span>
          <span className="text-[calc(var(--font-size)-2px)] text-text-muted shrink-0 leading-tight">
            ·
          </span>
          <span
            className="text-[calc(var(--font-size)-2px)] font-mono text-text-muted shrink-0 leading-tight"
            title={commit.hash}
          >
            <HighlightedText text={commit.short_hash} query={searchQuery} />
          </span>
          {refs ? (
            <span
              className={`ml-auto shrink-0 text-[calc(var(--font-size)-3px)] font-medium px-1 py-px rounded leading-none truncate max-w-[96px] ${refPillStyle}`}
              title={refs.title}
            >
              {refs.primary}
              {refs.extraCount > 0 ? ` +${refs.extraCount}` : ''}
            </span>
          ) : null}
        </div>
      </div>

      {isExpanded ? (
        <CommitExpandPanel
          detail={detail}
          files={files}
          detailLoading={detailLoading}
          detailError={detailError}
          focusedFileIndex={focusedFileIndex}
          marginLeft={textLeft - 2}
          expandRef={expandRef}
          onOpenDiff={onOpenDiff}
          onPinFile={onPinFile}
        />
      ) : null}

      {menuOpen ? <CommitRowMenu menuRef={menuRef} /> : null}
    </div>
  );
}
