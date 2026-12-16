import { memo, useCallback, useMemo, useState } from 'react';

import type { GitBranchRef, GitRefEntry, GitRefTree } from '@/features/git/types';
import { cn } from '@/lib/utils';
import { Search } from '@/shared/components/icons';
import { Input } from '@/ui/Input';

import { RefGroupHeader, RefRow, RefTreeNodes, type TreeContext } from './RefTreeParts';
import {
  branchRefFromRefEntry,
  buildRefTreeHierarchy,
  countTreeBranches,
  filterRefEntries,
  filterRefTree,
} from './refTreeUtils';

export interface GitLogRefSidebarProps {
  tree: GitRefTree | null;
  loading: boolean;
  error: string | null;
  /** Current revision filter; `null` = HEAD (follows the checked-out branch). */
  revision: string | null;
  headSelected: boolean;
  aheadBehind: { ahead: number; behind: number } | null;
  onSelectRef: (entry: GitRefEntry) => void;
  onSelectHead: () => void;
  /** Branch-row right-click (locals/remotes only); absent = no branch menu. */
  onBranchContextMenu?: (branch: GitBranchRef, position: { x: number; y: number }) => void;
}

type GroupKey = 'locals' | 'remotes' | 'tags';

/** Left reference tree: local branch hierarchy / remotes / tags with local search. */
function GitLogRefSidebarComponent({
  tree,
  loading,
  error,
  revision,
  headSelected,
  aheadBehind,
  onSelectRef,
  onSelectHead,
  onBranchContextMenu,
}: GitLogRefSidebarProps) {
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<Record<GroupKey, boolean>>({
    locals: false,
    remotes: false,
    tags: false,
  });
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());

  const searching = query.trim() !== '';
  const hierarchy = useMemo(() => buildRefTreeHierarchy(tree?.locals ?? []), [tree]);
  const filteredLocalTree = useMemo(() => filterRefTree(hierarchy, query), [hierarchy, query]);
  const remoteHierarchy = useMemo(() => buildRefTreeHierarchy(tree?.remotes ?? []), [tree]);
  const filteredRemoteTree = useMemo(
    () => filterRefTree(remoteHierarchy, query),
    [remoteHierarchy, query],
  );
  const filteredTags = useMemo(() => filterRefEntries(tree?.tags ?? [], query), [tree, query]);

  const currentBranch = tree?.current_branch ?? null;
  const selectedEntry = useCallback((entry: GitRefEntry) => revision === entry.name, [revision]);

  const noMatches =
    searching &&
    countTreeBranches(filteredLocalTree) === 0 &&
    countTreeBranches(filteredRemoteTree) === 0 &&
    filteredTags.length === 0;

  const toggleGroup = (key: GroupKey) => setGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  const toggleFolder = useCallback((path: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  // Entry → structured branch ref conversion lives here (the single seam the
  // ref tree feeds): unconvertible entries (tags handled in RefRow, slash-less
  // remotes) simply never open a menu.
  const handleBranchContextMenu = useCallback(
    (entry: GitRefEntry, position: { x: number; y: number }) => {
      if (!onBranchContextMenu) return;
      const branch = branchRefFromRefEntry(entry);
      if (branch) onBranchContextMenu(branch, position);
    },
    [onBranchContextMenu],
  );

  // Absent host capability = no handler attached at all, so the native
  // context menu stays available instead of a handler that suppresses it
  // and does nothing.
  const branchContextMenu = onBranchContextMenu ? handleBranchContextMenu : undefined;

  const treeCtx = useMemo<TreeContext>(
    () => ({
      selectedEntry,
      currentBranch,
      aheadBehind,
      searching,
      collapsedFolders,
      onToggleFolder: toggleFolder,
      onSelectRef,
      onBranchContextMenu: branchContextMenu,
    }),
    [
      selectedEntry,
      currentBranch,
      aheadBehind,
      searching,
      collapsedFolders,
      toggleFolder,
      onSelectRef,
      branchContextMenu,
    ],
  );

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="git-log-ref-sidebar">
      <div className="relative shrink-0 p-1.5">
        <Search
          size={12}
          className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-text-muted"
        />
        <Input
          type="text"
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Branch or tag"
          aria-label="Filter branches or tags"
          data-testid="ref-sidebar-search"
          className="pl-6 font-sans text-[calc(var(--font-size)-1px)]"
        />
      </div>

      <div
        className="min-h-0 flex-1 overflow-auto px-1 pb-2"
        role="tree"
        aria-label="Git references"
      >
        {error ? (
          <div className="px-2 py-1 text-[calc(var(--font-size)-1px)] text-accent-red">{error}</div>
        ) : null}
        {!tree && loading ? (
          <div className="px-2 py-1 text-[calc(var(--font-size)-1px)] text-text-muted">
            Loading…
          </div>
        ) : null}
        {noMatches ? (
          <div
            className="px-2 py-1 text-[calc(var(--font-size)-1px)] text-text-muted"
            data-testid="ref-sidebar-empty"
          >
            No matching branches or tags
          </div>
        ) : null}

        <button
          type="button"
          role="treeitem"
          aria-selected={headSelected}
          data-testid="ref-row-head"
          title="HEAD (Current Branch)"
          className={cn(
            'flex h-7 w-full items-center rounded-md pr-2 text-left text-[var(--font-size)] cursor-pointer',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue',
            headSelected
              ? 'bg-accent-blue font-medium text-text-on-accent'
              : 'text-text-primary hover:bg-bg-hover',
          )}
          style={{ paddingLeft: 22 }}
          onClick={onSelectHead}
        >
          <span className="min-w-0 flex-1 truncate">HEAD (Current Branch)</span>
        </button>

        {tree ? (
          <>
            <RefGroupHeader
              label="Local"
              open={searching || groups.locals}
              onToggle={() => toggleGroup('locals')}
              testId="ref-group-locals"
            />
            {searching || groups.locals ? (
              <RefTreeNodes nodes={filteredLocalTree} depth={0} ctx={treeCtx} />
            ) : null}

            <RefGroupHeader
              label="Remote"
              open={searching || groups.remotes}
              onToggle={() => toggleGroup('remotes')}
              testId="ref-group-remotes"
            />
            {searching || groups.remotes ? (
              <RefTreeNodes nodes={filteredRemoteTree} depth={0} ctx={treeCtx} />
            ) : null}

            <RefGroupHeader
              label="Tags"
              open={searching || groups.tags}
              onToggle={() => toggleGroup('tags')}
              testId="ref-group-tags"
            />
            {searching || groups.tags
              ? filteredTags.map((entry) => (
                  <RefRow
                    key={entry.name}
                    entry={entry}
                    label={entry.name}
                    depth={0}
                    selected={selectedEntry(entry)}
                    isCurrentBranch={false}
                    aheadBehind={null}
                    onSelect={onSelectRef}
                    onBranchContextMenu={branchContextMenu}
                    testId={`ref-row-${entry.name}`}
                  />
                ))
              : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

export const GitLogRefSidebar = memo(GitLogRefSidebarComponent);
