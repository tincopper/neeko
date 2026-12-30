// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const deleteLiveSession = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const removeCachedMessages = vi.hoisted(() => vi.fn());

vi.mock('@/features/live-sessions/api/liveSessionsApi', () => ({ deleteLiveSession }));
vi.mock('../../components/messageCache', () => ({ removeCachedMessages }));

import { useEditorStore } from '@/shared/store/editorStore';
import type { Tab } from '@/shared/types/tab';

import { handleAgentChatTabCleanup } from '../agentChatTabCleanup';

const SPACE = 'p1\0';

function chatTab(id: string, sessionId?: string): Tab {
  return {
    id,
    scope: { kind: 'app' },
    title: id,
    data: { kind: 'agent-chat', agentId: 'pi', sessionId },
  };
}

function seedTabs(...tabs: Tab[]): void {
  useEditorStore.setState({ tabs: { [SPACE]: { tabs } }, editorLayout: {} }, false);
}

describe('agentChatTabCleanup — 关闭语义按 surface 分流', () => {
  beforeEach(() => {
    deleteLiveSession.mockClear();
    removeCachedMessages.mockClear();
    useEditorStore.setState({ tabs: {}, editorLayout: {} }, false);
  });

  /**
   * 中心 tab 是「收起视图」：会话留着，左侧那一行仍是「点回来」的入口
   * （与 Terminal 的 `Stopped` 行同一条语义）。变异验证：把这条分支删掉
   * ⇒ 中心关闭也会结束会话，恢复入口随之消失。
   */
  it('中心 tab ⇒ 保留会话（不调用 delete）', () => {
    handleAgentChatTabCleanup(SPACE, chatTab('t1', 'chat-1'), { surface: 'center' });
    expect(deleteLiveSession).not.toHaveBeenCalled();
  });

  it('pinned tab ⇒ 保留会话（钉住的是参照面板，不是辅助工作面）', () => {
    handleAgentChatTabCleanup(SPACE, chatTab('t1', 'chat-1'), { surface: 'pinned' });
    expect(deleteLiveSession).not.toHaveBeenCalled();
  });

  /**
   * dock 是主会话的辅助工作面：面板关掉就该结束会话。不结束的话 tab 一消失，
   * 这条会话就变成「没有 dock tab 承载」的普通会话，下一帧出现在左侧列表里。
   */
  it('右侧 dock ⇒ 结束会话（否则它会作为恢复行出现在左侧）', () => {
    handleAgentChatTabCleanup(SPACE, chatTab('t1', 'chat-1'), { surface: 'docked-right' });
    expect(deleteLiveSession).toHaveBeenCalledWith('chat-1');
  });

  it('左侧 dock ⇒ 同样结束会话', () => {
    handleAgentChatTabCleanup(SPACE, chatTab('t1', 'chat-1'), { surface: 'docked-left' });
    expect(deleteLiveSession).toHaveBeenCalledWith('chat-1');
  });

  it('同一会话仍被中心 tab 承载 ⇒ 不结束（否则那条中心 tab 会一起死）', () => {
    seedTabs(chatTab('center', 'chat-1'), chatTab('docked', 'chat-1'));

    handleAgentChatTabCleanup(SPACE, chatTab('docked', 'chat-1'), { surface: 'docked-right' });

    expect(deleteLiveSession).not.toHaveBeenCalled();
  });

  it('会话 id 还没铸造（静默会话未建立）⇒ 不做任何会话操作', () => {
    handleAgentChatTabCleanup(SPACE, chatTab('t1'), { surface: 'docked-right' });
    expect(deleteLiveSession).not.toHaveBeenCalled();
  });

  it('所有 surface 都清理 per-tab 消息缓存（内存卫生）', () => {
    handleAgentChatTabCleanup(SPACE, chatTab('t1', 'chat-1'), { surface: 'center' });
    expect(removeCachedMessages).toHaveBeenCalledWith('t1');
  });

  it('非 agent-chat tab 直接忽略（注册表按 kind 分发，防御性判定）', () => {
    const terminal: Tab = {
      id: 't2',
      scope: { kind: 'app' },
      title: 't2',
      data: { kind: 'terminal', agentId: null, ptySessionId: 'pty-1' },
    };
    handleAgentChatTabCleanup(SPACE, terminal, { surface: 'docked-right' });
    expect(removeCachedMessages).not.toHaveBeenCalled();
    expect(deleteLiveSession).not.toHaveBeenCalled();
  });
});
