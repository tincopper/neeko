import React from 'react';

import { ActionMenuDropdown, getActionMenuItems } from '@/features/action-menu';
import type { ActionContext } from '@/features/action-menu/types/actionMenu';
import type { SplitStateInfo } from '@/features/terminal';
import type { AgentConfig } from '@/shared/types';
import type { Tab } from '@/shared/types/tab';

import AgentBar from './AgentBar';
import TabBar from './TabBar';

interface PaneTabBarProps {
  /**
   * `full` = 中心编辑器 pane（完整工具栏：Action Menu / Agent Bar / 分屏控件）；
   * `dock` = 槽位 tab 宿主（只留 tab 条：停靠区不提供新建 / 分屏 / Agent Bar）。
   */
  chrome?: 'full' | 'dock';
  tabs: Tab[];
  activeTabId: string | null;
  pinnedTabIds: string[];
  onActivateTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onAddTerminalTab?: () => void;
  onNewFileTab: () => void;
  onTabContextMenu: (tabId: string, e: React.MouseEvent) => void;
  onActionMenuOpen?: (rect: DOMRect) => void;
  agents: AgentConfig[];
  renderTabLeading: (tab: Tab) => React.ReactNode;
  // Action menu
  actionMenuRect: DOMRect | null;
  actionMenuCtx: ActionContext;
  actionMenuItems: ReturnType<typeof getActionMenuItems>;
  onActionMenuClose: () => void;
  onActionMenuExecute: (item: ReturnType<typeof getActionMenuItems>[number]) => void;
  onActionMenuAgentTerminal: (agentId: string, agentName: string) => void;
  // Agent bar
  showAgentBarContent: boolean;
  showAgentBarRow: boolean;
  currentAgentId: string | null;
  compactMode: boolean;
  onAgentClick: (agent: AgentConfig) => void;
  // Split controls
  splitInfo: SplitStateInfo;
  onSplitHorizontal: () => void;
  onSplitVertical: () => void;
  onClosePane: () => void;
}

/**
 * 编辑器面板头部：TabBar、ActionMenu 下拉、Agent 快捷栏与分栏控制按钮。
 */
function PaneTabBar({
  chrome = 'full',
  tabs,
  activeTabId,
  pinnedTabIds,
  onActivateTab,
  onCloseTab,
  onAddTerminalTab,
  onNewFileTab,
  onTabContextMenu,
  onActionMenuOpen,
  agents,
  renderTabLeading,
  actionMenuRect,
  actionMenuCtx,
  actionMenuItems,
  onActionMenuClose,
  onActionMenuExecute,
  onActionMenuAgentTerminal,
  showAgentBarContent,
  showAgentBarRow,
  currentAgentId,
  compactMode,
  onAgentClick,
  splitInfo,
  onSplitHorizontal,
  onSplitVertical,
  onClosePane,
}: PaneTabBarProps) {
  // 分屏 / 关面板控件：只在中心 pane（full chrome）出现。
  //
  // 它们的**落点是 tab 条右侧**，不是单独一行。旧实现把它们放在「Agent Bar 那一行」的
  // 末尾，于是没有可用 agent 时整行只剩这几个图标 + 一段空白 —— 一条没有内容的横带。
  // 分屏能力与 agent 列表本来就没有关系，寄居在那一行只是历史巧合。
  const splitControls =
    chrome === 'full' && showAgentBarRow ? (
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          className="tb-icon-btn flex items-center justify-center w-6 h-6 rounded-md transition-colors text-text-secondary hover:bg-bg-hover hover:text-text-primary"
          title={splitInfo.canSplit ? 'Split Horizontal' : 'Maximum panes reached'}
          disabled={!splitInfo.canSplit}
          onClick={onSplitHorizontal}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <rect x="1" y="2" width="10" height="8" stroke="currentColor" strokeWidth="1" />
            <path d="M6 2V10" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
        <button
          className="tb-icon-btn flex items-center justify-center w-6 h-6 rounded-md transition-colors text-text-secondary hover:bg-bg-hover hover:text-text-primary"
          title={splitInfo.canSplit ? 'Split Vertical' : 'Maximum panes reached'}
          disabled={!splitInfo.canSplit}
          onClick={onSplitVertical}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <rect x="1" y="2" width="10" height="8" stroke="currentColor" strokeWidth="1" />
            <path d="M1 6H11" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
        {splitInfo.paneCount > 1 && (
          <button
            className="tb-icon-btn flex items-center justify-center w-6 h-6 rounded-md transition-colors text-text-secondary hover:bg-bg-hover hover:text-text-primary"
            title="Close Pane"
            onClick={onClosePane}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path
                d="M3 3L9 9M9 3L3 9"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </div>
    ) : null;

  return (
    <div className="shrink-0 bg-bg-secondary">
      <div className="h-8 flex items-center px-2 gap-1">
        <div className="flex-1 min-w-0">
          <TabBar
            tabs={tabs}
            activeTabId={activeTabId}
            pinnedTabIds={pinnedTabIds}
            onActivateTab={onActivateTab}
            onCloseTab={onCloseTab}
            onAddTerminalTab={chrome === 'full' ? onAddTerminalTab : undefined}
            onActionMenuOpen={chrome === 'full' ? onActionMenuOpen : undefined}
            onContextMenu={onTabContextMenu}
            onNewFileTab={chrome === 'full' ? onNewFileTab : undefined}
            // pinned 面板同样可发起拖拽（拖出 = unpin 移动）；pinned 内部
            // 排序由 resolveDropAction 判 none 拒绝，视觉上弹回原位。
            // dock 宿主不参与中心 DndContext（P1 无跨 surface 拖拽）⇒ 不可排序。
            reorderable={chrome === 'full'}
            agents={agents}
            renderTabLeading={renderTabLeading}
          />
        </div>
        {splitControls}
        {chrome === 'full' && actionMenuRect && (
          <ActionMenuDropdown
            items={actionMenuItems}
            ctx={actionMenuCtx}
            anchorRect={actionMenuRect}
            onClose={onActionMenuClose}
            onExecute={onActionMenuExecute}
            onAddAgentTerminal={onActionMenuAgentTerminal}
          />
        )}
      </div>

      {chrome === 'full' && showAgentBarRow && showAgentBarContent && (
        <div className="px-2 py-1 flex flex-wrap items-center gap-1">
          <AgentBar
            agents={agents}
            selectedAgentId={currentAgentId}
            compactMode={compactMode}
            onAgentClick={onAgentClick}
          />
        </div>
      )}
    </div>
  );
}

export default React.memo(PaneTabBar);
