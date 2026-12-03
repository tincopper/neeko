import { DndContext } from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import type { AgentConfig } from '@/shared/types';
import type { SessionView } from '@/shared/types/liveSessions';
import type { Tab } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createSessionView } from '@/testing/factories';

import TabItem from '../TabItem';
import { renderEditorTabLeading } from '../TabItemLeading';

/** 测试身份源：项目 id → WorkspaceSession（主仓形态）。 */
function mkSession(projectId: string) {
  return WorkspaceSession.of(projectId, null);
}

function renderTabItem(
  tab: Tab,
  agents: AgentConfig[] = [],
  handlers: { onContextMenu?: (tabId: string, e: unknown) => void } = {},
) {
  return render(
    <DndContext>
      <SortableContext items={[tab.id]} strategy={horizontalListSortingStrategy}>
        <TabItem
          tab={tab}
          isActive
          renderLeading={(t) => renderEditorTabLeading(t, agents)}
          onActivate={vi.fn()}
          onClose={vi.fn()}
          onContextMenu={handlers.onContextMenu}
        />
      </SortableContext>
    </DndContext>,
  );
}

describe('TabItem agent icon', () => {
  const terminalTab: Tab = {
    id: 'tab-1',
    title: 'claude session',
    data: {
      kind: 'terminal',
      agentId: 'custom-agent',
    },
  };

  it('should_show_custom_agent_icon_when_icon_is_absolute_path', () => {
    const customPath = '/Users/me/Library/Application Support/com.neeko.app/agent-icons/abc.png';
    const agents: AgentConfig[] = [
      {
        id: 'custom-agent',
        name: 'My Agent',
        command: 'my-agent',
        args: [],
        env: {},
        icon: customPath,
        enabled: true,
      },
    ];

    renderTabItem(terminalTab, agents);

    const img = screen.getByTestId('agent-icon');
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute('src', `asset://localhost/${customPath}`);
  });

  it('should_fall_back_to_kind_icon_when_agent_missing', () => {
    renderTabItem(terminalTab, []);

    expect(screen.queryByTestId('agent-icon')).not.toBeInTheDocument();
    expect(screen.getByText('claude session')).toBeInTheDocument();
  });
});

describe('TabItem browser favicon', () => {
  it('有 favicon 时显示网站图标而非 Globe', () => {
    const browserTab: Tab = {
      id: 'tab-b1',
      scope: { kind: 'workspace', session: mkSession('p1') },
      title: 'GitHub',
      data: {
        kind: 'browser',
        url: 'https://github.com',
        favicon: 'https://github.com/favicon.ico',
      },
    };

    renderTabItem(browserTab);

    const img = screen.getByTestId('browser-favicon');
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute('src', 'https://github.com/favicon.ico');
    expect(screen.getByText('GitHub')).toBeInTheDocument();
  });

  it('无 favicon 时回退到 Globe 图标', () => {
    const browserTab: Tab = {
      id: 'tab-b2',
      scope: { kind: 'workspace', session: mkSession('p1') },
      title: 'Browser',
      data: { kind: 'browser', url: '' },
    };

    renderTabItem(browserTab);

    expect(screen.queryByTestId('browser-favicon')).not.toBeInTheDocument();
  });
});

describe('TabItem 右键菜单的键盘可达性', () => {
  const terminalTab: Tab = {
    id: 'tab-ctx',
    title: 'ctx',
    data: { kind: 'terminal', agentId: 'custom-agent' },
  };

  it('焦点态 tab 的 tabIndex === 0（否则 Shift+F10 无从落到它上面）', () => {
    renderTabItem(terminalTab);

    expect(screen.getByRole('tab')).toHaveAttribute('tabindex', '0');
  });

  it('contextmenu 已接线：Shift+F10 在浏览器里派发的就是它', () => {
    const onContextMenu = vi.fn();
    renderTabItem(terminalTab, [], { onContextMenu });

    fireEvent.contextMenu(screen.getByRole('tab'));

    expect(onContextMenu).toHaveBeenCalledWith('tab-ctx', expect.anything());
  });
});

describe('TabItem close button pointer isolation', () => {
  const terminalTab: Tab = {
    id: 'tab-1',
    title: 'claude session',
    data: {
      kind: 'terminal',
      agentId: 'custom-agent',
    },
  };

  it('should_call_onClose_when_close_button_clicked_in_reorderable_mode', () => {
    const onClose = vi.fn();
    render(
      <DndContext>
        <SortableContext items={[terminalTab.id]} strategy={horizontalListSortingStrategy}>
          <TabItem tab={terminalTab} isActive reorderable onActivate={vi.fn()} onClose={onClose} />
        </SortableContext>
      </DndContext>,
    );

    const closeBtn = screen.getByTitle('Close tab');
    // pointerDown on × must not start a drag; click must still close.
    fireEvent.pointerDown(closeBtn);
    fireEvent.pointerUp(closeBtn);
    fireEvent.click(closeBtn);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith('tab-1');
  });
});

describe('renderEditorTabLeading 状态点', () => {
  const tab: Tab = { id: 'tab-status', title: 'agent', data: { kind: 'terminal', agentId: 'pi' } };

  /** 状态 → 可见名（`SessionStatusIcon` 的 `aria-label`）：断言的是用户/读屏器看到的东西。 */
  const LABELS = {
    running: '运行中',
    awaitingApproval: '等待审批',
    failed: '失败',
    ready: '就绪',
    stopped: '已停止',
  } as const;

  const leading = (state?: SessionView['state']) =>
    render(
      <>
        {renderEditorTabLeading(
          tab,
          [],
          state ? createSessionView({ sessionId: 'pty-1', state }) : null,
        )}
      </>,
    );

  /// `unverified` = 「还没收到上报」。tab 上的点只回答「哪个 tab 需要我」——
  /// 它不能回答，且会落在**每个**刚打开 / 未装 hooks 的 tab 上（用户实测：一排灰虚环）。
  /// 反证：去掉 `TabItemLeading` 里的过滤，本用例立刻红。
  it('未知状态不画状态点（不是画一个灰环）', () => {
    leading('unverified');
    expect(screen.queryByRole('img', { name: '未知' })).not.toBeInTheDocument();
  });

  /// 有结论的状态照旧显示 —— 过滤只针对「没有信息」的那一格，不能顺手把运行中/失败也吞掉。
  it.each(Object.entries(LABELS))('%s 仍然画点', (state, label) => {
    leading(state as SessionView['state']);
    expect(screen.getByRole('img', { name: label })).toHaveAttribute('data-session-state', state);
  });

  /// 未注册（`null`）同样不画点：与 `SessionStatusIcon` 的 `status` 契约一致。
  it('没有会话时不画点', () => {
    leading();
    expect(screen.queryByRole('img', { name: '未知' })).not.toBeInTheDocument();
  });
});
