import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import type { AgentChatQueuedPrompt } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { readQueuedPrompts, useCommandQueue } from '../useCommandQueue';

/**
 * 队列的**唯一事实源是 tab data**（`AgentChatTabData.queuedPrompts`）。
 *
 * 旧实现是 hook 内的 `useState`：切 tab 卸载即丢，且没有任何消费/失败/暂停动作 ——
 * 运行中按 Enter 的 prompt 被 `handleSend` 静默吞掉。这里的用例钉住两件事：
 *
 * 1. 每个动作都落到 tab data（因此切 tab / remount 仍可见）；
 * 2. 动作是**读-改-写**（`beginNext` 原子移除），不依赖上一次渲染的 props 副本，
 *    否则「同一项被两个回调各取一次」会重复发送。
 */

const TAB_KEY = WorkspaceSession.of('p1', null).key;
const TAB_ID = 't1';

/** 一份完整的队列项（快照字段见 PRD：files / skills / agent / model / workspace）。 */
function snapshot(text: string): Omit<AgentChatQueuedPrompt, 'id' | 'status'> {
  return {
    text,
    files: [`@${text}.ts`],
    skills: ['s1'],
    agentId: 'opencode',
    modelId: 'm1',
    workspaceKey: TAB_KEY,
  };
}

function seedTab() {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useEditorStore.getState().addTab({
    id: TAB_ID,
    scope: { kind: 'workspace', session: WorkspaceSession.of('p1', null) },
    title: 'Agent Chat',
    data: { kind: 'agent-chat' },
  });
}

/** 订阅 tab data 再交给 hook —— 生产形态同源（`PaneContent` 传 `activeTab.data`）。 */
function useQueueUnderTest() {
  const tab = useEditorStore((s) => s.tabs[TAB_KEY]?.tabs.find((t) => t.id === TAB_ID));
  const items = tab?.data.kind === 'agent-chat' ? (tab.data.queuedPrompts ?? []) : [];
  return useCommandQueue({ tabKey: TAB_KEY, tabId: TAB_ID, items });
}

function storedQueue(): AgentChatQueuedPrompt[] {
  return readQueuedPrompts(TAB_KEY, TAB_ID);
}

describe('useCommandQueue（tab data 队列）', () => {
  beforeEach(seedTab);

  it('初始为空，并把 enqueue 写入 tab data', () => {
    const { result } = renderHook(useQueueUnderTest);
    expect(result.current.items).toEqual([]);

    act(() => result.current.enqueue(snapshot('first')));
    act(() => result.current.enqueue(snapshot('second')));

    expect(result.current.items.map((i) => i.text)).toEqual(['first', 'second']);
    // 事实源是 store（关 tab / 切 tab 后仍能读回）
    expect(storedQueue().map((i) => i.text)).toEqual(['first', 'second']);
    expect(result.current.items[0].status).toBe('queued');
    expect(result.current.items[0].id).toBeTruthy();
    expect(result.current.items[0].id).not.toBe(result.current.items[1].id);
  });

  it('beginNext 原子取走第一条 queued（同步读写，重复调用不重复取）', () => {
    const { result } = renderHook(useQueueUnderTest);
    act(() => result.current.enqueue(snapshot('first')));
    act(() => result.current.enqueue(snapshot('second')));

    let first: AgentChatQueuedPrompt | null = null;
    let second: AgentChatQueuedPrompt | null = null;
    act(() => {
      first = result.current.beginNext();
      second = result.current.beginNext();
    });

    expect(first?.text).toBe('first');
    expect(second?.text).toBe('second');
    expect(storedQueue()).toEqual([]);
    expect(result.current.beginNext()).toBeNull();
  });

  it('beginNext 跳过 failed / paused，只取 queued', () => {
    const { result } = renderHook(useQueueUnderTest);
    act(() => result.current.enqueue(snapshot('one')));
    act(() => result.current.enqueue(snapshot('two')));
    act(() => {
      const failed = result.current.beginNext();
      if (failed) result.current.fail(failed, 'boom');
    });

    let next: AgentChatQueuedPrompt | null = null;
    act(() => {
      next = result.current.beginNext();
    });
    expect(next?.text).toBe('two');
  });

  it('fail 把项插回队首并标记 failed + 原因', () => {
    const { result } = renderHook(useQueueUnderTest);
    act(() => result.current.enqueue(snapshot('first')));
    act(() => result.current.enqueue(snapshot('second')));

    let item: AgentChatQueuedPrompt | null = null;
    act(() => {
      item = result.current.beginNext();
    });
    act(() => {
      if (item) result.current.fail(item, 'Conflict: session expired');
    });

    const items = result.current.items;
    expect(items).toHaveLength(2);
    // 失败项可辨识、带原因，且不会因 beginNext 再次被自动消费
    expect(items[0]).toMatchObject({ text: 'first', status: 'failed' });
    expect(items[0].error).toContain('Conflict');
    expect(items[1]).toMatchObject({ text: 'second', status: 'queued' });
    expect(result.current.beginNext()?.text).toBe('second');
  });

  it('pauseAll 只把 queued 转 paused（failed 原样保留），resume 反过来', () => {
    const { result } = renderHook(useQueueUnderTest);
    act(() => result.current.enqueue(snapshot('a')));
    act(() => result.current.enqueue(snapshot('b')));

    let failed: AgentChatQueuedPrompt | null = null;
    act(() => {
      failed = result.current.beginNext();
    });
    act(() => {
      if (failed) result.current.fail(failed, 'boom');
    });
    act(() => result.current.pauseAll());

    expect(result.current.items.map((i) => i.status)).toEqual(['failed', 'paused']);
    expect(result.current.items[0].error).toBe('boom');

    act(() => result.current.resume());
    expect(result.current.items.map((i) => i.status)).toEqual(['failed', 'queued']);
  });

  it('remove 删单条，clear 清空（写 undefined）', () => {
    const { result } = renderHook(useQueueUnderTest);
    act(() => result.current.enqueue(snapshot('a')));
    act(() => result.current.enqueue(snapshot('b')));
    const id = result.current.items[0].id;

    act(() => result.current.remove(id));
    expect(result.current.items.map((i) => i.text)).toEqual(['b']);

    act(() => result.current.clear());
    expect(result.current.items).toEqual([]);
    expect(storedQueue()).toEqual([]);
  });

  it('旧 tab 没有 queuedPrompts 字段时按空队列读（持久化 tab data 兼容）', () => {
    const { result } = renderHook(useQueueUnderTest);
    expect(result.current.items).toEqual([]);
    // 读取端不抛错，写入端补齐字段
    act(() => result.current.enqueue(snapshot('a')));
    expect(storedQueue()).toHaveLength(1);
  });
});
