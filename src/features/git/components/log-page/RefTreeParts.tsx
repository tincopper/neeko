import type { GitRefEntry } from '@/features/git/types';
import { cn } from '@/lib/utils';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Folder,
  GitBranch,
  Tag,
} from '@/shared/components/icons';

import type { RefTreeNode } from './refTreeUtils';

/** Base indent for items under a group header + per-depth indent for nested folders. */
const ITEM_BASE_PADDING = 22;
const ITEM_DEPTH_STEP = 14;

function iconForKind(kind: GitRefEntry['kind'], selected: boolean) {
  const color = selected ? 'text-text-on-accent' : undefined;
  switch (kind) {
    case 'remote':
      return <Cloud size={13} className={color ?? 'text-accent-green'} />;
    case 'tag':
      return <Tag size={12} className={color ?? 'text-accent-yellow'} />;
    default:
      return <GitBranch size={12} className={color ?? 'text-accent-blue'} />;
  }
}

export interface TreeContext {
  selectedEntry: (entry: GitRefEntry) => boolean;
  currentBranch: string | null;
  aheadBehind: { ahead: number; behind: number } | null;
  searching: boolean;
  collapsedFolders: ReadonlySet<string>;
  onToggleFolder: (path: string) => void;
  onSelectRef: (entry: GitRefEntry) => void;
  /** Right-click on a branch row (never fires for tags); must not change the log filter. */
  onBranchContextMenu?: (entry: GitRefEntry, position: { x: number; y: number }) => void;
}

export function RefGroupHeader({
  label,
  open,
  onToggle,
  testId,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-expanded={open}
      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[calc(var(--font-size)-1px)] font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue"
      onClick={onToggle}
    >
      {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
      <span className="truncate">{label}</span>
    </button>
  );
}

export function RefRow({
  entry,
  label,
  depth,
  selected,
  isCurrentBranch,
  aheadBehind,
  onSelect,
  onBranchContextMenu,
  testId,
}: {
  entry: GitRefEntry;
  label: string;
  depth: number;
  selected: boolean;
  isCurrentBranch: boolean;
  aheadBehind: { ahead: number; behind: number } | null;
  onSelect: (entry: GitRefEntry) => void;
  onBranchContextMenu?: (entry: GitRefEntry, position: { x: number; y: number }) => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={selected}
      data-testid={testId}
      title={entry.name}
      className={cn(
        'flex h-6 w-full items-center gap-1.5 rounded-md px-2 text-left text-[calc(var(--font-size)-1px)] cursor-pointer',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue',
        selected
          ? 'bg-accent-blue text-text-on-accent font-medium'
          : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
      )}
      style={{ paddingLeft: ITEM_BASE_PADDING + depth * ITEM_DEPTH_STEP }}
      onClick={() => onSelect(entry)}
      onContextMenu={
        entry.kind !== 'tag' && onBranchContextMenu
          ? (e) => {
              // Right-click opens the branch menu only — it must not change
              // the log filter (that is the left-click `onSelectRef` semantic).
              e.preventDefault();
              onBranchContextMenu(entry, { x: e.clientX, y: e.clientY });
            }
          : undefined
      }
    >
      <span
        aria-hidden="true"
        data-testid={`${testId}-icon`}
        data-icon-kind={entry.kind}
        className="inline-flex shrink-0 items-center justify-center"
      >
        {iconForKind(entry.kind, selected)}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {isCurrentBranch ? (
        <Check
          size={12}
          className={cn('shrink-0', selected ? 'text-text-on-accent' : 'text-accent-green')}
          data-testid="current-branch-check"
        />
      ) : null}
      {isCurrentBranch && aheadBehind && aheadBehind.ahead > 0 ? (
        <span
          className={cn(
            'shrink-0 text-[calc(var(--font-size)-2px)] font-medium tabular-nums',
            selected ? 'text-text-on-accent' : 'text-accent-green',
          )}
          title={`${aheadBehind.ahead} ahead`}
        >
          ↑{aheadBehind.ahead}
        </span>
      ) : null}
      {isCurrentBranch && aheadBehind && aheadBehind.behind > 0 ? (
        <span
          className={cn(
            'shrink-0 text-[calc(var(--font-size)-2px)] font-medium tabular-nums',
            selected ? 'text-text-on-accent' : 'text-accent-blue',
          )}
          title={`${aheadBehind.behind} behind`}
        >
          ↓{aheadBehind.behind}
        </span>
      ) : null}
    </button>
  );
}

export function RefTreeNodes({
  nodes,
  depth,
  ctx,
}: {
  nodes: RefTreeNode[];
  depth: number;
  ctx: TreeContext;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === 'branch') {
          return (
            <RefRow
              key={node.fullName}
              entry={node.entry}
              label={node.name}
              depth={depth}
              selected={ctx.selectedEntry(node.entry)}
              isCurrentBranch={node.entry.name === ctx.currentBranch}
              aheadBehind={ctx.aheadBehind}
              onSelect={ctx.onSelectRef}
              onBranchContextMenu={ctx.onBranchContextMenu}
              testId={`ref-row-${node.fullName}`}
            />
          );
        }
        const collapsed = !ctx.searching && ctx.collapsedFolders.has(node.path);
        return (
          <div key={node.path}>
            <button
              type="button"
              data-testid={`ref-folder-${node.path}`}
              aria-expanded={!collapsed}
              className="flex h-6 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[calc(var(--font-size)-1px)] text-text-muted hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue"
              style={{ paddingLeft: ITEM_BASE_PADDING + depth * ITEM_DEPTH_STEP }}
              onClick={() => ctx.onToggleFolder(node.path)}
            >
              {collapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
              <span
                aria-hidden="true"
                data-testid={`ref-folder-${node.path}-icon`}
                data-icon-kind="folder"
                className="inline-flex shrink-0 items-center justify-center"
              >
                <Folder size={12} className="text-text-muted" />
              </span>
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
            </button>
            {collapsed ? null : <RefTreeNodes nodes={node.children} depth={depth + 1} ctx={ctx} />}
          </div>
        );
      })}
    </>
  );
}
