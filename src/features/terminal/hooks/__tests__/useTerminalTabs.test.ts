import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useTerminalTabs } from '@/features/terminal/hooks/useTerminalTabs';
import { activeTabIdOf, useEditorStore } from '@/shared/store/editorStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

vi.mock('@/features/terminal/components/terminalTabCleanup', async () => {
  const { useEditorStore } = await import('@/shared/store/editorStore');
  return {
    closeEditorTab: vi.fn((tabKey: string, tabId: string) => {
      useEditorStore.getState().closeTab(tabKey, tabId);
    }),
    closeAllEditorTabs: vi.fn((tabKey: string) => {
      useEditorStore.getState().clearProjectTabs(tabKey);
    }),
    cleanupTerminalsForTab: vi.fn(),
    cleanupTerminalsForTabKey: vi.fn(),
  };
});

const PROJECT_ID = 'test-project';
const SPACE = WorkspaceSession.of(PROJECT_ID, null).key;

describe('useTerminalTabs', () => {
  beforeEach(() => {
    // Clear the unified store tabs between tests
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
  });

  it('should close the last tab and set activeTabId to null', () => {
    const { result } = renderHook(() => useTerminalTabs());

    let tabId = '';
    act(() => {
      tabId = result.current.addTab(PROJECT_ID)!.id;
    });

    expect(result.current.getTabs(SPACE)).toHaveLength(1);
    expect(activeTabIdOf(SPACE)).toBe(tabId);

    act(() => {
      result.current.closeTab(SPACE, tabId);
    });

    expect(result.current.getTabs(SPACE)).toHaveLength(0);
    expect(activeTabIdOf(SPACE)).toBeNull();
  });

  it('should activate adjacent tab when closing a middle tab', () => {
    const { result } = renderHook(() => useTerminalTabs());

    let tab2Id = '';
    let tab3Id = '';
    act(() => {
      result.current.addTab(PROJECT_ID);
      const tab2 = result.current.addTab(PROJECT_ID);
      tab2Id = tab2!.id;
      const tab3 = result.current.addTab(PROJECT_ID);
      tab3Id = tab3!.id;
    });

    expect(result.current.getTabs(SPACE)).toHaveLength(3);
    expect(activeTabIdOf(SPACE)).toBe(tab3Id);

    act(() => {
      result.current.closeTab(SPACE, tab2Id);
    });

    expect(result.current.getTabs(SPACE)).toHaveLength(2);
    expect(activeTabIdOf(SPACE)).toBe(tab3Id);
  });

  it('should switch to previous tab when closing the last tab in list', () => {
    const { result } = renderHook(() => useTerminalTabs());

    let tab1Id = '';
    let tab2Id = '';
    act(() => {
      tab1Id = result.current.addTab(PROJECT_ID)!.id;
      const tab2 = result.current.addTab(PROJECT_ID);
      tab2Id = tab2!.id;
    });

    expect(activeTabIdOf(SPACE)).toBe(tab2Id);

    act(() => {
      result.current.closeTab(SPACE, tab2Id);
    });

    expect(result.current.getTabs(SPACE)).toHaveLength(1);
    expect(activeTabIdOf(SPACE)).toBe(tab1Id);
  });

  describe('handleAgentClick', () => {
    it('创建新 agent tab 并返回 TerminalTab 对象', () => {
      const { result } = renderHook(() => useTerminalTabs());

      let firstTab: string | undefined;
      act(() => {
        firstTab = result.current.addTab(PROJECT_ID)!.id;
      });

      const agent = { id: 'claude-code', name: 'Claude Code', command: 'claude', args: [] };
      let created: ReturnType<typeof result.current.handleAgentClick> = null;
      act(() => {
        created = result.current.handleAgentClick(PROJECT_ID, agent);
      });

      expect(created).not.toBeNull();
      expect(result.current.getTabs(SPACE)).toHaveLength(2);
      expect(activeTabIdOf(SPACE)).not.toBe(firstTab);
    });

    it('新 tab 携带正确的 agentId，标题用 agent 名占位', () => {
      const { result } = renderHook(() => useTerminalTabs());

      const agent = { id: 'cursor-agent', name: 'Cursor Agent', command: 'cursor', args: [] };
      let created: ReturnType<typeof result.current.handleAgentClick> = null;
      act(() => {
        result.current.addTab(PROJECT_ID);
        created = result.current.handleAgentClick(PROJECT_ID, agent);
      });

      expect(created).not.toBeNull();
      expect(created?.agentId).toBe('cursor-agent');
      // 会话起名前用 agent 名占位；真标题到手后由 `resolveTabTitle` 覆盖
      expect(created?.title).toBe('Cursor Agent');
    });

    it('达到 10 个 tab 上限时返回 null', () => {
      const { result } = renderHook(() => useTerminalTabs());

      // 创建 10 个终端 tab
      act(() => {
        for (let i = 0; i < 10; i++) {
          result.current.addTab(PROJECT_ID);
        }
      });

      expect(result.current.getTabs(SPACE)).toHaveLength(10);

      const agent = { id: 'claude-code', name: 'Claude Code', command: 'claude', args: [] };
      let created: ReturnType<typeof result.current.handleAgentClick> = null;
      act(() => {
        created = result.current.handleAgentClick(PROJECT_ID, agent);
      });

      // 第 11 次应返回 null（上限），不再创建新 tab
      expect(created).toBeNull();
      expect(result.current.getTabs(SPACE)).toHaveLength(10);
    });
  });
});

/**
 * `openExistingTerminalTab`（接回既有会话）入口回归。
 *
 * 判据的核心是**同一后端会话只能有一个 tab**：drain 是 per-session 的单队列
 * （后端 `SessionDrain` 按 session 存），两个 tab 同时拉会各自偷走对方要的字节 ——
 * 表现为两个终端都缺输出。这是后端缓冲模型的直接后果，不是 UI 偏好。
 */

/** 该 tab 空间里 terminal tab 的 `attachSessionId` 列表（断言「接回字段真的落在 tab 上」）。 */
function attachIdsOf(tabKey: string): (string | undefined)[] {
  return (useEditorStore.getState().tabs[tabKey]?.tabs ?? []).flatMap((tab) =>
    tab.data.kind === 'terminal' ? [tab.data.attachSessionId] : [],
  );
}

describe('useTerminalTabs.openExistingTerminalTab', () => {
  beforeEach(() => {
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
  });

  it('打开一个接回既有会话的 tab：写入 attachSessionId 并激活', () => {
    const { result } = renderHook(() => useTerminalTabs());

    let created: ReturnType<typeof result.current.openExistingTerminalTab> = null;
    act(() => {
      created = result.current.openExistingTerminalTab(PROJECT_ID, 'lead-session', 'Team Lead');
    });

    expect(created).not.toBeNull();
    expect(created!.id).not.toBe('');
    expect(created!.projectId).toBe(PROJECT_ID);
    expect(created!.title).toBe('Team Lead');

    expect(attachIdsOf(SPACE)).toEqual(['lead-session']);
    expect(activeTabIdOf(SPACE)).toBe(created!.id);
  });

  it('同一 sessionId 第二次调用：不开新 tab，激活已有的那个', () => {
    const { result } = renderHook(() => useTerminalTabs());

    let first: ReturnType<typeof result.current.openExistingTerminalTab> = null;
    act(() => {
      first = result.current.openExistingTerminalTab(PROJECT_ID, 'lead-session', 'Team Lead');
      // 用户切到别的 tab —— 此时再打开同一会话必须回到原来那个，而不是复制一个。
      result.current.addTab(PROJECT_ID);
    });

    const takenOver = first!;
    expect(activeTabIdOf(SPACE)).not.toBe(takenOver.id);

    const tabsBefore = useEditorStore.getState().tabs[SPACE].tabs.length;

    let second: ReturnType<typeof result.current.openExistingTerminalTab> = null;
    act(() => {
      second = result.current.openExistingTerminalTab(PROJECT_ID, 'lead-session', 'Team Lead');
    });

    expect(second!.id).toBe(takenOver.id);
    expect(useEditorStore.getState().tabs[SPACE].tabs.length).toBe(tabsBefore);
    // 中途 `addTab` 开的普通 tab 不算接回（filter 掉 undefined）
    expect(attachIdsOf(SPACE).filter(Boolean)).toEqual(['lead-session']);
    expect(activeTabIdOf(SPACE)).toBe(takenOver.id);
  });

  it('不同 sessionId：各开一个 tab（不误判成重复）', () => {
    const { result } = renderHook(() => useTerminalTabs());

    act(() => {
      result.current.openExistingTerminalTab(PROJECT_ID, 'lead-session', 'Team Lead');
    });
    act(() => {
      result.current.openExistingTerminalTab(PROJECT_ID, 'member-session', 'Member');
    });

    expect(attachIdsOf(SPACE)).toEqual(['lead-session', 'member-session']);
  });

  it('与 addTab 共用配额：满 10 个 terminal tab 时返回 null', () => {
    const { result } = renderHook(() => useTerminalTabs());

    act(() => {
      for (let i = 0; i < 10; i++) result.current.addTab(PROJECT_ID);
    });

    let created: ReturnType<typeof result.current.openExistingTerminalTab> = null;
    act(() => {
      created = result.current.openExistingTerminalTab(PROJECT_ID, 'lead-session', 'Team Lead');
    });

    expect(created).toBeNull();
    expect(attachIdsOf(SPACE)).toEqual(Array.from({ length: 10 }, () => undefined));
  });
});
