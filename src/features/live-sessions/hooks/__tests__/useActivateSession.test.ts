import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const activateUnitMock = vi.hoisted(() => vi.fn());

vi.mock('../../utils/activateUnit', () => ({ activateUnit: activateUnitMock }));

import { tabHostView } from '@/shared/dock';
import { createDefaultDockState, useDockStore } from '@/shared/store/dockStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { selectActiveTab, selectDockedActiveTab } from '@/shared/store/editorTabSelectors';
import { useProjectStore } from '@/shared/store/projectStore';
import type { SessionView } from '@/shared/types/liveSessions';
import type { Tab } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

import { useActivateSession } from '../useActivateSession';

const WS = WorkspaceSession.of('p1', '/proj-wt');

function chatSession(overrides: Partial<SessionView> = {}): SessionView {
  return {
    sessionId: 'chat-1',
    kind: 'chat',
    attribution: { kind: 'user' },
    agentId: 'pi',
    workspaceKey: WS.key,
    title: '旧会话',
    titleSource: 'prompt',
    state: 'stopped',
    startedAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    turnCount: 1,
    hasUserInput: true,
    nativeSessionId: 'native-1',
    ...overrides,
  };
}

function seedChatTab(data: Tab['data']): Tab {
  const tab: Tab = {
    id: 'c2',
    scope: { kind: 'workspace', session: WS },
    title: 'Agent Chat',
    data,
  };
  useEditorStore.getState().addTab(tab);
  return tab;
}

describe('useActivateSession — chat 会话点回来', () => {
  beforeEach(() => {
    activateUnitMock.mockReset();
    activateUnitMock.mockResolvedValue(undefined);
    useEditorStore.setState({ tabs: {}, editorLayout: {}, lastTabActivation: null });
    useDockStore.setState({ ...createDefaultDockState(), leftZoneExpandedBeforeLibrary: null });
    useProjectStore.setState({ activeProjectId: 'p1' });
  });

  /**
   * 旧版本（或修复前点过）留下的空 tab 只有 `sourceSessionId`，甚至绑着一条无关的
   * silent 会话 id。直接激活它 = 白纸 —— 真机表现就是「点了还是没内容」。
   * 必须把恢复目标补进同一条 tab（不新建、不丢草稿）。
   *
   * 变异验证：把 restore 分支去掉（落到 recreate / activate）→ 本用例红。
   */
  it('legacy blank tab is upgraded in place with the restore target and activated', async () => {
    const legacy = seedChatTab({
      kind: 'agent-chat',
      agentId: 'pi',
      sourceSessionId: 'chat-1',
      sessionId: 'ac_stale',
    });
    const selectProject = vi.fn();
    const { result } = renderHook(() => useActivateSession(selectProject as never));

    act(() => {
      result.current(chatSession());
    });
    await act(async () => {
      await flushMicrotasks(8);
    });

    const state = useEditorStore.getState();
    const tabs = state.tabs[WS.key]?.tabs ?? [];
    expect(tabs).toHaveLength(1);
    expect(tabs[0].id).toBe(legacy.id);
    expect(tabs[0].data).toMatchObject({
      kind: 'agent-chat',
      sourceSessionId: 'chat-1',
      conversationId: 'pi:native-1',
      resumeConversationId: 'pi:native-1',
      resumeNativeSessionId: 'native-1',
    });
    expect(selectActiveTab(state, WS.key)?.id).toBe(legacy.id);
    expect(activateUnitMock).toHaveBeenCalledWith(
      expect.objectContaining({ selectProject }),
      'p1',
      '/proj-wt',
    );
  });

  it('clicking a docked chat session reveals its host before activating the tab', async () => {
    const chat = seedChatTab({
      kind: 'agent-chat',
      agentId: 'pi',
      sessionId: 'chat-1',
    });
    useEditorStore.getState().dockTab(WS.key, chat.id, 'right');

    const selectProject = vi.fn();
    const { result } = renderHook(() => useActivateSession(selectProject as never));

    act(() => {
      result.current(chatSession());
    });
    await act(async () => {
      await flushMicrotasks(8);
    });

    expect(useDockStore.getState().zones.right).toEqual({
      expanded: true,
      activeView: tabHostView('right'),
    });
    const state = useEditorStore.getState();
    expect(selectDockedActiveTab(state.tabs[WS.key], state.editorLayout[WS.key], 'right')?.id).toBe(
      chat.id,
    );
  });

  /** 已带恢复目标的 tab：再点只激活，不改写目标（避免把恢复中的目标重置）。 */
  it('a tab that already carries a restore target is only activated', async () => {
    const restoring = seedChatTab({
      kind: 'agent-chat',
      agentId: 'pi',
      sourceSessionId: 'chat-1',
      conversationId: 'pi:native-1',
      resumeConversationId: 'pi:native-1',
      resumeNativeSessionId: 'native-1',
    });
    const selectProject = vi.fn();
    const { result } = renderHook(() => useActivateSession(selectProject as never));

    act(() => {
      result.current(chatSession());
    });
    await act(async () => {
      await flushMicrotasks(8);
    });

    const state = useEditorStore.getState();
    expect(state.tabs[WS.key]?.tabs).toHaveLength(1);
    expect(selectActiveTab(state, WS.key)?.id).toBe(restoring.id);
    // 目标保持原样（没有第二次写入 / 没有新建）。
    expect(state.tabs[WS.key]?.tabs[0].data).toMatchObject({
      resumeConversationId: 'pi:native-1',
    });
  });
});
