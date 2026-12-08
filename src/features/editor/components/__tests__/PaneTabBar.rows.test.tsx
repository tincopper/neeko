/**
 * `PaneTabBar` 的**行数**契约：没有可用 agent 时不得留一条空横带。
 *
 * 事故形态：分屏 / 关面板控件寄居在「Agent Bar 那一行」的末尾，而那一行的渲染条件
 * 只是「当前 tab 是 terminal」。于是一个没装 agent 的终端 tab 会渲染出一整行，
 * 行内只有几个图标和一段 `flex-1` 空白 —— 视觉上是一条没有内容的横带。
 *
 * 分屏能力与 agent 列表本来就没有关系，所以修法是**换落点**（并入 tab 条右侧），
 * 而不是把控件一起藏掉。
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { AgentConfig } from '@/shared/types';
import type { Tab } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import PaneTabBar from '../PaneTabBar';

const SESSION = WorkspaceSession.of('p1', null);

function terminalTab(): Tab {
  return {
    id: 'term-1',
    scope: { kind: 'workspace', session: SESSION },
    title: 'Terminal',
    data: { kind: 'terminal', agentId: null },
  };
}

const AGENTS: AgentConfig[] = [
  { id: 'claude', name: 'Claude Code', enabled: true, command: 'claude' },
];

function renderBar(overrides: {
  showAgentBarContent: boolean;
  agents?: AgentConfig[];
}): HTMLElement {
  const utils = render(
    <PaneTabBar
      tabs={[terminalTab()]}
      activeTabId="term-1"
      pinnedTabIds={[]}
      onActivateTab={vi.fn()}
      onCloseTab={vi.fn()}
      onNewFileTab={vi.fn()}
      onTabContextMenu={vi.fn()}
      agents={overrides.agents ?? []}
      renderTabLeading={() => null}
      actionMenuRect={null}
      actionMenuCtx={{ agents: [], onExecute: vi.fn() } as never}
      actionMenuItems={[]}
      onActionMenuClose={vi.fn()}
      onActionMenuExecute={vi.fn()}
      onActionMenuAgentTerminal={vi.fn()}
      showAgentBarContent={overrides.showAgentBarContent}
      showAgentBarRow
      currentAgentId={null}
      compactMode
      onAgentClick={vi.fn()}
      splitInfo={
        {
          canSplit: true,
          paneCount: 1,
          activePaneId: 'left',
        } as never
      }
      onSplitHorizontal={vi.fn()}
      onSplitVertical={vi.fn()}
      onClosePane={vi.fn()}
    />,
  );
  return utils.container;
}

/** 根元素下直接子元素的数量 = 这个头部占了几行。 */
function rowCount(container: HTMLElement): number {
  return container.firstElementChild?.children.length ?? 0;
}

describe('PaneTabBar — 无 agent 时不留空行', () => {
  it('没有可用 agent ⇒ 只有 tab 条一行', () => {
    const view = renderBar({ showAgentBarContent: false });
    expect(rowCount(view)).toBe(1);
  });

  it('分屏控件仍在（换落点而不是删功能）', () => {
    renderBar({ showAgentBarContent: false });
    expect(screen.getByTitle('Split Horizontal')).toBeInTheDocument();
    expect(screen.getByTitle('Split Vertical')).toBeInTheDocument();
  });

  it('有可用 agent ⇒ 两行（tab 条 + agent 行）', () => {
    const view = renderBar({ showAgentBarContent: true, agents: AGENTS });
    expect(rowCount(view)).toBe(2);
  });
});
