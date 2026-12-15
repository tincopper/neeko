import { useEffect, useMemo, useRef, useState } from 'react';

import type { GitRefTree } from '@/features/git/types';
import { Cloud, GitBranch } from '@/shared/components/icons';

import { BranchMenuTree } from './BranchMenuTree';
import {
  FilterMenuGroupHeader,
  FilterMenuItem,
  FilterMenuSearch,
  FilterMenuSeparator,
  FilterMenuSurface,
  FilterTriggerButton,
} from './FilterMenuPrimitives';
import { branchFilterLabel, type BranchFilter } from './filterUtils';
import {
  buildRefTreeHierarchy,
  countTreeBranches,
  filterRefTree,
  type RefTreeBranchNode,
} from './refTreeUtils';

export interface BranchFilterMenuProps {
  tree: GitRefTree | null;
  value: BranchFilter;
  aheadBehind: { ahead: number; behind: number } | null;
  onChange: (filter: BranchFilter) => void;
  compact?: boolean;
}

/** Toolbar branch filter: scope presets + searchable grouped local/remote branches. */
export function BranchFilterMenu({
  tree,
  value,
  aheadBehind,
  onChange,
  compact = false,
}: BranchFilterMenuProps) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState({ local: false, remote: false });
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  const searching = query.trim() !== '';
  const localTree = useMemo(() => buildRefTreeHierarchy(tree?.locals ?? []), [tree]);
  const remoteTree = useMemo(() => buildRefTreeHierarchy(tree?.remotes ?? []), [tree]);
  const filteredLocalTree = useMemo(() => filterRefTree(localTree, query), [localTree, query]);
  const filteredRemoteTree = useMemo(() => filterRefTree(remoteTree, query), [remoteTree, query]);
  const localCount = countTreeBranches(filteredLocalTree);
  const remoteCount = countTreeBranches(filteredRemoteTree);
  const currentBranch = tree?.current_branch ?? null;

  const pick = (filter: BranchFilter) => {
    onChange(filter);
    setOpen(false);
    setQuery('');
  };

  const toggleFolder = (path: string) =>
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const renderLocalRow = (node: RefTreeBranchNode, depth: number) => {
    const entry = node.entry;
    const isCurrent = entry.name === currentBranch;
    const isSelected = value.kind === 'ref' && value.name === entry.name;
    const meta =
      isCurrent && (aheadBehind || entry.upstream) ? (
        <>
          {aheadBehind && aheadBehind.ahead > 0 ? (
            <span className="tabular-nums text-accent-green">↑{aheadBehind.ahead}</span>
          ) : null}
          {aheadBehind && aheadBehind.behind > 0 ? (
            <span className="tabular-nums text-accent-blue">↓{aheadBehind.behind}</span>
          ) : null}
          {entry.upstream ? (
            <span className="max-w-[110px] truncate" title={entry.upstream}>
              {entry.upstream}
            </span>
          ) : null}
        </>
      ) : null;
    return (
      <FilterMenuItem
        key={`local:${entry.name}`}
        label={node.name}
        title={entry.name}
        checked={isCurrent || isSelected}
        indent={depth}
        icon={<GitBranch size={12} className="text-accent-blue" />}
        meta={meta}
        testId={`branch-filter-local-${entry.name}`}
        onClick={() => pick({ kind: 'ref', name: entry.name, refKind: 'local' })}
      />
    );
  };

  const renderRemoteRow = (node: RefTreeBranchNode, depth: number) => {
    const entry = node.entry;
    const isSelected = value.kind === 'ref' && value.name === entry.name;
    return (
      <FilterMenuItem
        key={`remote:${entry.name}`}
        label={node.name}
        title={entry.name}
        checked={isSelected}
        indent={depth}
        icon={<Cloud size={13} className="text-accent-green" />}
        testId={`branch-filter-remote-${entry.name}`}
        onClick={() => pick({ kind: 'ref', name: entry.name, refKind: 'remote' })}
      />
    );
  };

  const noMatches = searching && localCount === 0 && remoteCount === 0;

  return (
    <>
      <FilterTriggerButton
        ref={anchorRef}
        label={branchFilterLabel(value)}
        title="Filter by branch"
        testId="log-filter-branch"
        open={open}
        active={value.kind !== 'head'}
        compact={compact}
        icon={<GitBranch size={13} />}
        onClick={() => setOpen((v) => !v)}
      />
      <FilterMenuSurface
        anchorRef={anchorRef}
        open={open}
        onClose={() => {
          setOpen(false);
          setQuery('');
        }}
        closeLabel="Close branch filter"
        widthClass="w-[320px] max-w-[360px]"
      >
        <FilterMenuSearch
          ref={searchRef}
          value={query}
          onChange={setQuery}
          placeholder="Search branches by name"
          ariaLabel="Search branches by name"
          testId="branch-filter-search"
        />
        <div
          className="min-h-0 flex-1 overflow-y-auto py-1"
          role="listbox"
          aria-label="Branch filter"
        >
          <FilterMenuItem
            label="HEAD (Current Branch)"
            checked={value.kind === 'head'}
            testId="branch-filter-head"
            onClick={() => pick({ kind: 'head' })}
          />
          <FilterMenuItem
            label="All Branches"
            checked={value.kind === 'all'}
            testId="branch-filter-all"
            onClick={() => pick({ kind: 'all' })}
          />
          <FilterMenuItem
            label="Local Branches"
            checked={value.kind === 'local'}
            testId="branch-filter-local-scope"
            onClick={() => pick({ kind: 'local' })}
          />
          <FilterMenuItem
            label="Remote Branches"
            checked={value.kind === 'remote'}
            testId="branch-filter-remote-scope"
            onClick={() => pick({ kind: 'remote' })}
          />
          <FilterMenuSeparator />
          {noMatches ? (
            <div className="px-3 py-4 text-center text-[var(--font-size)] text-text-muted">
              No branches found
            </div>
          ) : null}
          {tree && !noMatches ? (
            <>
              {!searching || localCount > 0 ? (
                <>
                  <FilterMenuGroupHeader
                    label="Local"
                    count={tree.locals.length}
                    open={searching || !collapsed.local}
                    onToggle={() => setCollapsed((c) => ({ ...c, local: !c.local }))}
                    testId="branch-filter-group-local"
                  />
                  {searching || !collapsed.local ? (
                    <BranchMenuTree
                      nodes={filteredLocalTree}
                      searching={searching}
                      collapsedFolders={collapsedFolders}
                      onToggleFolder={toggleFolder}
                      renderBranch={renderLocalRow}
                    />
                  ) : null}
                </>
              ) : null}
              {!searching || remoteCount > 0 ? (
                <>
                  <FilterMenuGroupHeader
                    label="Remote"
                    count={tree.remotes.length}
                    open={searching || !collapsed.remote}
                    onToggle={() => setCollapsed((c) => ({ ...c, remote: !c.remote }))}
                    testId="branch-filter-group-remote"
                  />
                  {searching || !collapsed.remote ? (
                    <BranchMenuTree
                      nodes={filteredRemoteTree}
                      searching={searching}
                      collapsedFolders={collapsedFolders}
                      onToggleFolder={toggleFolder}
                      renderBranch={renderRemoteRow}
                    />
                  ) : null}
                </>
              ) : null}
            </>
          ) : null}
        </div>
      </FilterMenuSurface>
    </>
  );
}
