import { beforeEach, describe, expect, it, vi } from 'vitest';

const openAgentChatTab = vi.hoisted(() => vi.fn());

vi.mock('@/features/agent-chat/api/openChatTab', () => ({ openAgentChatTab }));

import type { SessionView } from '@/shared/types/liveSessions';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { recreateSessionTab } from '../sessionTabFactory';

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

describe('recreateSessionTab — chat 重建', () => {
  beforeEach(() => {
    openAgentChatTab.mockReset();
  });

  /**
   * 点击已结束的会话 = **回到那次对话**：新 tab 必须带 `resume*` 恢复目标，
   * 打开后自动拉历史并原生 resume。只开一张空页会让用户以为内容丢了。
   *
   * 同时保留 `sourceSessionId` 供连点去重（空 tab 在首轮消息前没有 `sessionId`）。
   *
   * 变异验证：去掉 `resumeConversationId` → 本用例红。
   */
  it('ended chat: opens with the history/resume target, not a blank page', async () => {
    await recreateSessionTab(chatSession(), WS);

    expect(openAgentChatTab).toHaveBeenCalledTimes(1);
    expect(openAgentChatTab).toHaveBeenCalledWith(WS, {
      agentId: 'pi',
      title: '旧会话',
      data: {
        sourceSessionId: 'chat-1',
        conversationId: 'pi:native-1',
        resumeConversationId: 'pi:native-1',
        resumeNativeSessionId: 'native-1',
      },
    });
  });

  /** 进程还活着 ⇒ 接回同一个 Neeko 会话（写 `sessionId`），不另开也不 resume。 */
  it('live chat: attaches the existing Neeko session id', async () => {
    await recreateSessionTab(chatSession({ state: 'ready' }), WS);

    expect(openAgentChatTab).toHaveBeenCalledWith(WS, {
      agentId: 'pi',
      title: '旧会话',
      data: { sourceSessionId: 'chat-1', sessionId: 'chat-1' },
    });
  });

  /** 没有原生 id：无从恢复，保持空 tab（但仍写来源标记，连点不重复）。 */
  it('chat without a native session id falls back to a blank tab', async () => {
    await recreateSessionTab(chatSession({ nativeSessionId: null }), WS);

    expect(openAgentChatTab).toHaveBeenCalledWith(WS, {
      agentId: 'pi',
      title: '旧会话',
      data: { sourceSessionId: 'chat-1' },
    });
  });

  it('纯 shell 会话（无 agent）也能重建，agentId 回落 undefined', async () => {
    await recreateSessionTab(chatSession({ agentId: null }), WS);

    expect(openAgentChatTab).toHaveBeenCalledWith(WS, {
      agentId: undefined,
      title: '旧会话',
      data: { sourceSessionId: 'chat-1' },
    });
  });
});
