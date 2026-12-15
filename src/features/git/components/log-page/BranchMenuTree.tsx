import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { ChevronDown, ChevronRight, Folder } from '@/shared/components/icons';

import type { RefTreeBranchNode, RefTreeNode } from './refTreeUtils';

export interface BranchMenuTreeProps {
  nodes: RefTreeNode[];
  depth?: number;
  searching: boolean;
  collapsedFolders: ReadonlySet<string>;
  onToggleFolder: (path: string) => void;
  renderBranch: (node: RefTreeBranchNode, depth: number) => ReactNode;
}

/** Folder-grouped branch tree for the branch filter menu popup. */
export function BranchMenuTree({
  nodes,
  depth = 0,
  searching,
  collapsedFolders,
  onToggleFolder,
  renderBranch,
}: BranchMenuTreeProps) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === 'branch') {
          return <div key={node.fullName}>{renderBranch(node, depth)}</div>;
        }
        const collapsed = !searching && collapsedFolders.has(node.path);
        return (
          <div key={node.path}>
            <button
              type="button"
              data-testid={`branch-filter-folder-${node.path}`}
              aria-expanded={!collapsed}
              className={cn(
                'flex w-full items-center gap-1.5 py-1.5 pr-3 text-left text-[var(--font-size)] text-text-primary',
                'hover:bg-bg-hover cursor-pointer',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue',
              )}
              style={{ paddingLeft: 12 + depth * 14 }}
              onClick={() => onToggleFolder(node.path)}
            >
              {collapsed ? (
                <ChevronRight size={11} className="shrink-0 text-text-muted" />
              ) : (
                <ChevronDown size={11} className="shrink-0 text-text-muted" />
              )}
              <Folder size={12} className="shrink-0 text-text-muted" />
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
            </button>
            {collapsed ? null : (
              <BranchMenuTree
                nodes={node.children}
                depth={depth + 1}
                searching={searching}
                collapsedFolders={collapsedFolders}
                onToggleFolder={onToggleFolder}
                renderBranch={renderBranch}
              />
            )}
          </div>
        );
      })}
    </>
  );
}
