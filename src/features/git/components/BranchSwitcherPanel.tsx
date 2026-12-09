import { SearchIcon, ArrowUp, ArrowDown } from 'lucide-react';
import React, { useRef, useEffect, useMemo, useState, useCallback } from 'react';

import { cn } from '@/lib/utils';
import ContextMenu from '@/shared/components/ContextMenu';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';
import { Input } from '@/ui/Input';

import { buildBranchContextMenuItems } from './branchContextMenuItems';
import BranchSwitcherActions from './BranchSwitcherActions';

export interface BranchSwitcherPanelProps {
  branches: string[];
  currentBranch: string;
  favoriteBranches: string[];
  aheadBehind: Record<string, { ahead: number; behind: number }>;
  onCheckout: (branchName: string) => void;
  onToggleFavorite: (branchName: string) => void;
  /** 不传 = 当前宿主无此能力（如状态栏无弹窗宿主）→ 底部动作栏不渲染，不摆死按钮。 */
  onNewBranch?: () => void;
  onNewWorktree?: () => void;
  onClose: () => void;
}

/**
 * 行的视觉语言与 `shared/components/nav/NavRow` 同一套（导航列表的行骨架）：
 * 圆角行块 + `bg-bg-selected` 表示当前项 + `hover:bg-bg-hover`。
 *
 * 为什么不直接用 `NavRow`：本列表是 `role="listbox"`，子项必须是 `option`，而 `NavRow`
 * 渲染的是 `<button>`（`role=button`）—— 套进来 ARIA 就错了。故只复用**类的语言**。
 */
const ROW_CLASS =
  'mx-1 flex items-center gap-2 rounded-md px-2 py-1.5 text-[var(--font-size)] cursor-pointer select-none transition-colors duration-150';

/** 分组标题与 `NavSection` 的标题同一语汇（`text-micro` + 加宽字距 + 大写字）。 */
const SECTION_LABEL_CLASS = 'text-micro font-bold tracking-[0.14em] uppercase text-text-muted';

const LIST_ID = 'branch-switcher-list';
const optionId = (index: number) => `branch-switcher-option-${index}`;

type SectionType = 'local' | 'remote';

interface BranchItem {
  name: string;
  isRemote: boolean;
  isFavorite: boolean;
  isCurrent: boolean;
  section: SectionType;
}

function getSection(branchName: string): SectionType {
  if (branchName.includes('/')) return 'remote';
  return 'local';
}

function BranchSwitcherPanel({
  branches,
  currentBranch,
  favoriteBranches,
  aheadBehind,
  onCheckout,
  onToggleFavorite,
  onNewBranch,
  onNewWorktree,
  onClose,
}: BranchSwitcherPanelProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [focusIndex, setFocusIndex] = useState(-1);
  const [contextMenu, setContextMenu] = useState<{
    branch: string;
    x: number;
    y: number;
  } | null>(null);
  const copyToClipboard = useCopyToClipboard();

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  const allItems = useMemo<BranchItem[]>(() => {
    const items: BranchItem[] = [];
    for (const name of branches) {
      const section = getSection(name);
      items.push({
        name,
        isRemote: name.includes('/'),
        isFavorite: favoriteBranches.includes(name),
        isCurrent: name === currentBranch,
        section,
      });
    }
    return items;
  }, [branches, favoriteBranches, currentBranch]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return allItems;
    return allItems.filter((item) => item.name.toLowerCase().includes(q));
  }, [allItems, searchQuery]);

  const local = useMemo(() => filteredItems.filter((i) => i.section === 'local'), [filteredItems]);
  const remote = useMemo(
    () => filteredItems.filter((i) => i.section === 'remote'),
    [filteredItems],
  );

  const sections = useMemo(() => {
    const s: { type: SectionType; label: string; items: BranchItem[] }[] = [];
    if (local.length > 0) s.push({ type: 'local', label: 'Local', items: local });
    if (remote.length > 0)
      s.push({
        type: 'remote',
        label: 'Remote (origin)',
        items: remote,
      });
    return s;
  }, [local, remote]);

  const totalItems = sections.reduce((sum, s) => sum + s.items.length, 0);

  useEffect(() => {
    const id = setTimeout(() => setFocusIndex(-1), 0);
    return () => clearTimeout(id);
  }, [searchQuery]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (contextMenu) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setContextMenu(null);
        }
        return;
      }

      switch (e.key) {
        case 'Escape':
          e.preventDefault();
          onClose();
          break;
        case 'ArrowDown':
          e.preventDefault();
          setFocusIndex((prev) => (prev < totalItems - 1 ? prev + 1 : 0));
          break;
        case 'ArrowUp':
          e.preventDefault();
          setFocusIndex((prev) => (prev > 0 ? prev - 1 : totalItems - 1));
          break;
        case 'Enter': {
          e.preventDefault();
          if (searchQuery && filteredItems.length === 1 && !filteredItems[0].isCurrent) {
            onCheckout(filteredItems[0].name);
            onClose();
          } else if (focusIndex >= 0 && focusIndex < totalItems) {
            let idx = 0;
            for (const section of sections) {
              for (const item of section.items) {
                if (idx === focusIndex) {
                  if (!item.isCurrent) {
                    onCheckout(item.name);
                    onClose();
                  }
                  return;
                }
                idx++;
              }
            }
          }
          break;
        }
        case ' ': {
          e.preventDefault();
          if (focusIndex >= 0 && focusIndex < totalItems) {
            let idx = 0;
            for (const section of sections) {
              for (const item of section.items) {
                if (idx === focusIndex) {
                  onToggleFavorite(item.name);
                  return;
                }
                idx++;
              }
            }
          }
          break;
        }
      }
    },
    [
      contextMenu,
      totalItems,
      searchQuery,
      filteredItems,
      focusIndex,
      sections,
      onCheckout,
      onClose,
      onToggleFavorite,
    ],
  );

  useEffect(() => {
    if (focusIndex >= 0 && listRef.current) {
      const items = listRef.current.querySelectorAll<HTMLElement>('[data-branch-index]');
      items[focusIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [focusIndex]);

  const handleContextMenu = useCallback((e: React.MouseEvent, branchName: string) => {
    e.preventDefault();
    setContextMenu({ branch: branchName, x: e.clientX, y: e.clientY });
  }, []);

  // 右键菜单项是**数据**：构建规则收在纯函数里（可直测「哪些项禁用」），
  // 定位/夹紧/portal/Escape 收在 `shared/components/ContextMenu`。
  const contextMenuItems = useMemo(
    () =>
      contextMenu
        ? buildBranchContextMenuItems({
            branch: contextMenu.branch,
            currentBranch,
            onCheckout,
            onClose,
            onCopyName: (name) => void copyToClipboard(name, 'branch name'),
          })
        : [],
    [contextMenu, currentBranch, onCheckout, onClose, copyToClipboard],
  );

  const hasItems = totalItems > 0;

  let globalIdx = 0;

  return (
    <div className="bg-bg-secondary border border-border rounded-lg min-w-[260px] max-w-[360px] shadow-xl overflow-hidden flex flex-col">
      {/* Search —— 表单控件走 `ui/Input`（IME 分词空格守卫 / WebKit 关断 / 统一 focus），
          这里只把它压平成行内形态（无边框、透明底、无内距）。 */}
      <div className="flex items-center gap-1.5 px-3 py-2 border-b border-border focus-within:border-accent-blue/40">
        <SearchIcon size={12} className="text-text-muted shrink-0" />
        <Input
          ref={searchRef}
          size="sm"
          className="h-5 flex-1 border-0 bg-transparent px-0 py-0 font-sans text-[var(--font-size)] focus:border-transparent focus:ring-0"
          placeholder="Search branches..."
          aria-label="Search branches"
          // combobox + listbox：焦点留在输入框，方向键经 `aria-activedescendant` 驱动列表。
          role="combobox"
          aria-expanded
          aria-autocomplete="list"
          aria-controls={LIST_ID}
          aria-activedescendant={focusIndex >= 0 ? optionId(focusIndex) : undefined}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>

      {/* Branch list */}
      {/* `role="listbox"` 只包列表本身：搜索框不是 option，放进 listbox 里 ARIA 是错的。 */}
      <div
        ref={listRef}
        className="max-h-[320px] min-h-0 flex-1 overflow-y-auto p-1"
        id={LIST_ID}
        role="listbox"
        aria-label="Branches"
      >
        {!hasItems && (
          <div className="px-2 py-8 text-center text-[var(--font-size)] text-text-muted">
            No branches found
          </div>
        )}

        {sections.map((section) => (
          <div key={section.type}>
            {/* Section header */}
            <div className="flex items-center px-2 pt-2 pb-1">
              <span className={SECTION_LABEL_CLASS}>{section.label}</span>
            </div>

            {/* Section items */}
            {section.items.map((item) => {
              const idx = globalIdx++;
              const ab = aheadBehind[item.name] ?? null;
              const isFocused = focusIndex === idx;

              return (
                <div
                  key={item.name}
                  id={optionId(idx)}
                  data-branch-index={idx}
                  role="option"
                  aria-selected={item.isCurrent}
                  tabIndex={-1}
                  className={cn(
                    ROW_CLASS,
                    item.isCurrent
                      ? 'bg-bg-selected text-text-primary'
                      : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
                    // 焦点用 ring、状态用底色：两者可同时成立（当前分支也能被键盘聚焦），
                    // 不会互相覆盖。与列表行的 `ring-inset` 约定一致。
                    isFocused && 'ring-1 ring-inset ring-accent-blue/40',
                  )}
                  onClick={() => {
                    if (!item.isCurrent) {
                      onCheckout(item.name);
                      onClose();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (!item.isCurrent) {
                        onCheckout(item.name);
                        onClose();
                      }
                    }
                  }}
                  onContextMenu={(e) => handleContextMenu(e, item.name)}
                >
                  {/* Star —— 纯视觉的鼠标快捷方式：`option` 里不能嵌 `role="button"`。
                      键盘用户的等价路径是 Space（下方 `onKeyDown` 已实现并有用例）。 */}
                  <span
                    aria-hidden
                    className={cn(
                      'shrink-0 w-3.5 text-center text-[11px] leading-none cursor-pointer transition-colors duration-100',
                      item.isFavorite
                        ? 'text-accent-yellow'
                        : 'text-text-muted/30 hover:text-accent-yellow',
                    )}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite(item.name);
                    }}
                    title={item.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                  >
                    {item.isFavorite ? '\u2605' : '\u2606'}
                  </span>

                  {/* Name */}
                  <span
                    className={cn(
                      'flex-1 truncate',
                      item.isCurrent ? 'font-semibold text-accent-blue' : 'font-medium',
                    )}
                  >
                    {item.name}
                  </span>

                  {/* Ahead/Behind — only on focused or active branch */}
                  {(isFocused || item.isCurrent) && ab && (ab.ahead > 0 || ab.behind > 0) && (
                    <span className="flex items-center gap-1 shrink-0 text-meta text-text-muted font-sans">
                      {ab.ahead > 0 && (
                        <span
                          className="flex items-center gap-0.5 text-accent-green"
                          title={`${ab.ahead} ahead`}
                        >
                          <ArrowUp size={9} />
                          {ab.ahead}
                        </span>
                      )}
                      {ab.behind > 0 && (
                        <span
                          className="flex items-center gap-0.5 text-accent-blue"
                          title={`${ab.behind} behind`}
                        >
                          <ArrowDown size={9} />
                          {ab.behind}
                        </span>
                      )}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* Bottom action bar —— 能力缺席（如状态栏无弹窗宿主）时整体不渲染，不摆死按钮。 */}
      <BranchSwitcherActions
        onNewBranch={onNewBranch}
        onNewWorktree={onNewWorktree}
        onClose={onClose}
      />

      {/* Context Menu —— 共享组件：视口夹紧 + 超长滚动 + portal + Escape/外部点击 */}
      {contextMenu ? (
        <ContextMenu
          items={contextMenuItems}
          position={{ x: contextMenu.x, y: contextMenu.y }}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
    </div>
  );
}

export default React.memo(BranchSwitcherPanel);
