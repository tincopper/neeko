// @vitest-environment node
/**
 * 派发器的穷举 switch：四种 kind 各走正确端口，失败显式返回 `{ ok: false, error }`。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import { selectActiveTabId } from '@/shared/store/editorTabSelectors';
import type { Tab, TabData } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

const { insertToTerminalTargetMock, agentCliTabsMock, launchMock } = vi.hoisted(() => ({
  insertToTerminalTargetMock: vi.fn(),
  agentCliTabsMock: vi.fn(),
  launchMock: vi.fn(),
}));
vi.mock('@/features/terminal', () => ({
  insertToTerminalTarget: insertToTerminalTargetMock,
  agentCliTabs: agentCliTabsMock,
}));
vi.mock('../agentTerminalLaunch', () => ({
  launchAgentTerminalWithPrompt: launchMock,
}));

import { dispatchSelectionAi } from '../dispatchSelectionAi';

const WS = WorkspaceSession.of('p1', null);

function addTab(id: string, data: TabData): Tab {
  const tab: Tab = {
    id,
    scope: { kind: 'workspace', session: WS },
    title: id,
    data,
  };
  useEditorStore.getState().addTab(tab);
  return tab;
}

function tabs(): Tab[] {
  return useEditorStore.getState().tabs[WS.key]?.tabs ?? [];
}

beforeEach(() => {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  insertToTerminalTargetMock.mockReset();
  launchMock.mockReset();
  // 仲裁口径由 terminal 域提供：这里只模拟「本 session 的 agent CLI 终端 + 是否前台」。
  agentCliTabsMock.mockReset();
  agentCliTabsMock.mockImplementation((session: WorkspaceSession) => {
    const state = useEditorStore.getState();
    const activeId = selectActiveTabId(state, session.key);
    return (state.tabs[session.key]?.tabs ?? [])
      .filter((t) => t.data.kind === 'terminal' && t.data.agentId !== null)
      .map((tab) => ({ tab, isFallback: tab.id !== activeId }));
  });
});

describe('dispatchSelectionAi', () => {
  describe('cli-terminal', () => {
    it('把消息 + 回车写进指定 tab（恒提交）', async () => {
      addTab('t1', { kind: 'terminal', agentId: 'claude' });
      addTab('t2', { kind: 'terminal', agentId: 'codex' });
      useEditorStore.getState().activateTab(WS.key, 't1');
      insertToTerminalTargetMock.mockReturnValue({ ok: true, landedTabTitle: 't2' });

      const result = await dispatchSelectionAi(
        WS,
        { kind: 'cli-terminal', tabId: 't2' },
        'fix the bug',
        { autoSend: false },
      );

      expect(result).toEqual({ ok: true });
      expect(insertToTerminalTargetMock).toHaveBeenCalledTimes(1);
      const [, target, text, opts] = insertToTerminalTargetMock.mock.calls[0];
      expect(target.tab.id).toBe('t2');
      expect(target.isFallback).toBe(true); // 前台是 t1
      expect(text).toBe('fix the bug'); // 不把 \r 塞进正文：提交由端口负责
      expect(opts).toEqual({ submit: true });
    });

    it('目标 tab 已失效 → ok:false 且不写', async () => {
      const result = await dispatchSelectionAi(WS, { kind: 'cli-terminal', tabId: 'gone' }, 'x');
      expect(result.ok).toBe(false);
      expect(result.error).toBeTruthy();
      expect(insertToTerminalTargetMock).not.toHaveBeenCalled();
    });

    it('PTY 未就绪（端口返回 ok:false）→ 透传失败', async () => {
      addTab('t1', { kind: 'terminal', agentId: 'claude' });
      insertToTerminalTargetMock.mockReturnValue({ ok: false });

      const result = await dispatchSelectionAi(WS, { kind: 'cli-terminal', tabId: 't1' }, 'x');
      expect(result.ok).toBe(false);
      expect(result.error).toBeTruthy();
    });
  });

  describe('chat-tab', () => {
    it('写 pendingPrompt 并激活目标 tab；autoSend 透传', async () => {
      addTab('c1', { kind: 'agent-chat', agentId: 'opencode' });
      addTab('c2', { kind: 'agent-chat', agentId: 'opencode' });
      useEditorStore.getState().activateTab(WS.key, 'c2');

      const result = await dispatchSelectionAi(
        WS,
        { kind: 'chat-tab', tabId: 'c1' },
        'review please',
        { autoSend: false },
      );

      expect(result).toEqual({ ok: true });
      const tab = tabs().find((t) => t.id === 'c1');
      expect(tab?.data.kind).toBe('agent-chat');
      if (tab?.data.kind === 'agent-chat') {
        expect(tab.data.pendingPrompt).toMatchObject({ text: 'review please', autoSend: false });
        expect(tab.data.pendingPrompt?.nonce).toBeTruthy();
      }
      expect(useEditorStore.getState().editorLayout[WS.key]?.groups.left.activeTabId).toBe('c1');
    });

    it('目标已关闭 → ok:false，不新建任何东西', async () => {
      const before = tabs().length;
      const result = await dispatchSelectionAi(WS, { kind: 'chat-tab', tabId: 'gone' }, 'x');
      expect(result.ok).toBe(false);
      expect(tabs()).toHaveLength(before);
    });
  });

  describe('new-chat', () => {
    it('按 Agent/模型新建并激活 Chat，pendingPrompt 就位', async () => {
      const result = await dispatchSelectionAi(
        WS,
        { kind: 'new-chat', agentId: 'pi', modelId: 'm1' },
        'explain this',
        { autoSend: true },
      );

      expect(result).toEqual({ ok: true });
      const created = tabs();
      expect(created).toHaveLength(1);
      const tab = created[0];
      expect(tab.data.kind).toBe('agent-chat');
      if (tab.data.kind === 'agent-chat') {
        expect(tab.data.agentId).toBe('pi');
        expect(tab.data.modelId).toBe('m1');
        expect(tab.data.pendingPrompt).toMatchObject({ text: 'explain this', autoSend: true });
        expect(tab.data.pendingPrompt?.nonce).toBeTruthy();
      }
      expect(useEditorStore.getState().editorLayout[WS.key]?.groups.left.activeTabId).toBe(tab.id);
    });

    it('modelId 为 null 时不写模型字段', async () => {
      await dispatchSelectionAi(WS, { kind: 'new-chat', agentId: 'pi', modelId: null }, 'x', {});
      const tab = tabs()[0];
      expect(tab.data.kind === 'agent-chat' && tab.data.modelId).toBeUndefined();
    });

    it('未指定 Agent（走默认）时丢弃 modelId —— 模型不属于「默认 agent」', async () => {
      await dispatchSelectionAi(WS, { kind: 'new-chat', agentId: '', modelId: 'm1' }, 'x', {});
      const tab = tabs()[0];
      expect(tab.data.kind === 'agent-chat' && tab.data.modelId).toBeUndefined();
    });
  });

  describe('new-cli', () => {
    it('经可复用的终端启动端口打出 prompt 命令', async () => {
      launchMock.mockResolvedValue({ ok: true });

      const result = await dispatchSelectionAi(
        WS,
        { kind: 'new-cli', agentId: 'opencode' },
        'fix it',
        {},
      );

      expect(result).toEqual({ ok: true });
      expect(launchMock).toHaveBeenCalledWith({
        projectId: WS.projectId,
        agentId: 'opencode',
        message: 'fix it',
      });
    });

    it('命令无法解析 → ok:false 并带原因', async () => {
      launchMock.mockResolvedValue({ ok: false, error: 'no command' });

      const result = await dispatchSelectionAi(WS, { kind: 'new-cli', agentId: 'broken' }, 'x', {});

      expect(result).toEqual({ ok: false, error: 'no command' });
    });
  });
});
