// @vitest-environment node
/**
 * 「把一次性 prompt 投给已存在的 Chat tab」唯一入口：写 `pendingPrompt` + 激活。
 *
 * 不区分 composer 是否已挂载 —— 未激活的 tab 在 `PaneContent` 里根本不存在，
 * 「消息投给谁」由 tab data 承载，消费发生在 composer 挂载之后。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { deliverChatPrompt, mintPendingPrompt } from '../deliverChatPrompt';

const WS = WorkspaceSession.of('p1', null);

function agentChatData(extra: Record<string, unknown> = {}) {
  return { kind: 'agent-chat' as const, agentId: 'opencode', ...extra };
}

function addChatTab(id: string, extra: Record<string, unknown> = {}): void {
  useEditorStore.getState().addTab({
    id,
    scope: { kind: 'workspace', session: WS },
    title: `chat-${id}`,
    data: agentChatData(extra),
  });
}

function dataOf(tabId: string) {
  const tab = useEditorStore.getState().tabs[WS.key]?.tabs.find((t) => t.id === tabId);
  return tab?.data.kind === 'agent-chat' ? tab.data : null;
}

beforeEach(() => {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
});

describe('mintPendingPrompt', () => {
  it('每次铸造唯一 nonce', () => {
    const a = mintPendingPrompt({ text: 'x', autoSend: true });
    const b = mintPendingPrompt({ text: 'x', autoSend: true });
    expect(a.nonce).toBeTruthy();
    expect(a.nonce).not.toBe(b.nonce);
    expect(a).toMatchObject({ text: 'x', autoSend: true });
  });
});

describe('deliverChatPrompt', () => {
  it('写入 pendingPrompt 并激活目标 tab', () => {
    addChatTab('c1');
    addChatTab('c2');
    useEditorStore.getState().activateTab(WS.key, 'c2');

    expect(deliverChatPrompt(WS, 'c1', { text: 'review this', autoSend: false })).toBe(true);

    expect(dataOf('c1')?.pendingPrompt).toMatchObject({ text: 'review this', autoSend: false });
    expect(dataOf('c1')?.pendingPrompt?.nonce).toBeTruthy();
    expect(useEditorStore.getState().editorLayout[WS.key]?.groups.left.activeTabId).toBe('c1');
  });

  it('保留 tab 的其它 data 字段', () => {
    addChatTab('c1', { modelId: 'm1', sessionId: 's1' });
    deliverChatPrompt(WS, 'c1', { text: 'go', autoSend: true });
    expect(dataOf('c1')).toMatchObject({ modelId: 'm1', sessionId: 's1' });
  });

  it('再次投递覆盖为新的 nonce', () => {
    addChatTab('c1');
    deliverChatPrompt(WS, 'c1', { text: 'first', autoSend: true });
    const first = dataOf('c1')?.pendingPrompt?.nonce;
    deliverChatPrompt(WS, 'c1', { text: 'second', autoSend: false });
    expect(dataOf('c1')?.pendingPrompt?.text).toBe('second');
    expect(dataOf('c1')?.pendingPrompt?.nonce).not.toBe(first);
  });

  it('目标不存在 / 不是 agent-chat → false 且不写', () => {
    useEditorStore.getState().addTab({
      id: 't1',
      scope: { kind: 'workspace', session: WS },
      title: 'terminal',
      data: { kind: 'terminal', agentId: null },
    });

    expect(deliverChatPrompt(WS, 'gone', { text: 'x', autoSend: true })).toBe(false);
    expect(deliverChatPrompt(WS, 't1', { text: 'x', autoSend: true })).toBe(false);
    expect(dataOf('gone')).toBeNull();
  });
});
