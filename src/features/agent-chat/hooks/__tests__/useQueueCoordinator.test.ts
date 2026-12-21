import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import type { AgentChatQueuedPrompt } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { deferred, flushMicrotasks } from '@/testing/async';

vi.mock('../../api/agentChatApi', () => ({
  startAgentChat: vi.fn(),
  cancelAgentStream: vi.fn(() => Promise.resolve()),
}));

import { startAgentChat } from '../../api/agentChatApi';
import { readQueuedPrompts } from '../useCommandQueue';
import { useQueueCoordinator, type TurnSettlement } from '../useQueueCoordinator';

/**
 * 调度器（`useQueueCoordinator`）的行为矩阵 —— 队列唯一的自动消费点。
 *
 * 关键竞态（`research/queue-restore-lifecycle.md` Q3/Q5）：
 *
 * - FIFO 消费点必须绑定**回合结算**，不能靠 `startAgentChat` 的 Promise 顺序；
 * - `turn_end` 与 `session_done` 会连续到达，同一次结算不得发送两次；
 * - stop / error / disconnect 之后**不得**继续自动投递（队列保留可见）。
 *
 * 交互都用同步 `handleSend` + 显式 `onTurnSettled`，异步链用 `flushMicrotasks`
 * 冲刷（`unit-test §9`：只 await 主链会产生假绿）。
 */

const SESSION = WorkspaceSession.of('p1', null);
const TAB_KEY = SESSION.key;
const TAB_ID = 't1';
const MULTI_TURN_UNSUPPORTED = '当前 agent 不支持运行中排队，请等待本轮结束';

const mockStart = vi.mocked(startAgentChat);

function seedTab() {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useEditorStore.getState().addTab({
    id: TAB_ID,
    scope: { kind: 'workspace', session: SESSION },
    title: 'Agent Chat',
    data: { kind: 'agent-chat', agentId: 'opencode' },
  });
}

function storedQueue(): AgentChatQueuedPrompt[] {
  return readQueuedPrompts(TAB_KEY, TAB_ID);
}

function submission(text: string) {
  return { promptText: text, files: [`${text}.ts`] };
}

/** 把队列动作包进有状态的 harness：`streaming` 与 `messages` 是真实 React 状态。 */
function setup(
  params: {
    multiTurn?: boolean;
    streaming?: boolean;
    restoring?: boolean;
    modelId?: string;
  } = {},
) {
  const sessionIdRef = { current: 's1' as string | undefined };
  const ensureSession = vi.fn(() => Promise.resolve(sessionIdRef.current ?? 's1'));
  const currentToken = vi.fn(() => ({ generation: 1, agentId: 'opencode' }));
  const isCurrent = vi.fn(() => true);
  const discardSession = vi.fn(() => {
    sessionIdRef.current = undefined;
  });
  const toRequestSkills = vi.fn(() => ['skill-a']);
  const setInput = vi.fn();
  const resetTurn = vi.fn();
  let currentModelId = params.modelId ?? 'm1';

  const view = renderHook(() => {
    const tab = useEditorStore((s) => s.tabs[TAB_KEY]?.tabs.find((t) => t.id === TAB_ID));
    const items = tab?.data.kind === 'agent-chat' ? (tab.data.queuedPrompts ?? []) : [];
    const queue = useQueueCoordinator({
      tabKey: TAB_KEY,
      tabId: TAB_ID,
      items,
      workspace: SESSION,
      agentId: 'opencode',
      modelId: currentModelId,
      toRequestSkills,
      sessionIdRef,
      ensureSession,
      currentToken,
      isCurrent,
      discardSession,
      setMessages: vi.fn(),
      setStreaming: vi.fn(),
      setInput,
      resetTurn,
      multiTurn: params.multiTurn ?? true,
      restoring: params.restoring ?? false,
      streaming: params.streaming ?? false,
    });
    return queue;
  });

  const settle = async (reason: TurnSettlement) => {
    act(() => view.result.current.onTurnSettled(reason));
    await flushMicrotasks();
  };

  return {
    ...view,
    settle,
    setModelId: (modelId: string) => {
      currentModelId = modelId;
      view.rerender();
    },
    ensureSession,
    currentToken,
    isCurrent,
    discardSession,
    toRequestSkills,
    sessionIdRef,
    setInput,
  };
}

describe('useQueueCoordinator', () => {
  beforeEach(() => {
    seedTab();
    mockStart.mockReset();
    mockStart.mockResolvedValue('s1');
  });

  it('streaming + multiTurn：入队而不发请求', () => {
    const { result } = setup({ streaming: true });

    let accepted = false;
    act(() => {
      accepted = result.current.handleSend(submission('queued while running'));
    });

    expect(accepted).toBe(true);
    expect(mockStart).not.toHaveBeenCalled();
    expect(result.current.queueItems).toHaveLength(1);
    expect(result.current.queueItems[0].status).toBe('queued');
  });

  it('多轮 FIFO：连续三条按回合结算逐条发送，重复结算不重发', async () => {
    const { result, settle } = setup();

    act(() => {
      result.current.handleSend(submission('one'));
    });
    await flushMicrotasks();
    // 首条立即发送；其余两条在运行中入队
    act(() => {
      result.current.handleSend(submission('two'));
      result.current.handleSend(submission('three'));
    });

    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockStart.mock.calls[0][0].prompt).toBe('one');
    expect(storedQueue().map((i) => i.text)).toEqual(['two', 'three']);

    await settle('completed');
    expect(mockStart).toHaveBeenCalledTimes(2);
    expect(mockStart.mock.calls[1][0].prompt).toBe('two');

    // 下一条在**下一个**结算才发（同一 turn 的重复结算由 useTurnStream 按
    // `(session_id, turn_id)` 去重，见 useTurnStream.test.ts）
    await settle('completed');
    expect(mockStart).toHaveBeenCalledTimes(3);
    expect(mockStart.mock.calls[2][0].prompt).toBe('three');

    await settle('completed');
    expect(mockStart).toHaveBeenCalledTimes(3);
    expect(storedQueue()).toEqual([]);
  });

  it('settlement 携带的快照字段随项发送（files / skills / model / agent / workspace）', async () => {
    const { result, settle } = setup();
    act(() => {
      result.current.handleSend(submission('one'));
    });
    await flushMicrotasks();
    act(() => {
      result.current.handleSend(submission('two'));
    });

    const queued = result.current.queueItems[0];
    expect(queued).toMatchObject({
      text: 'two',
      files: ['two.ts'],
      skills: ['skill-a'],
      agentId: 'opencode',
      modelId: 'm1',
      workspaceKey: TAB_KEY,
    });

    await settle('completed');
    expect(mockStart.mock.calls[1][0]).toMatchObject({
      agentId: 'opencode',
      modelId: 'm1',
      prompt: 'two',
      files: ['two.ts'],
      skills: ['skill-a'],
      workspace: SESSION,
      sessionId: 's1',
    });
  });

  it.each<TurnSettlement>(['stopped', 'error', 'disconnected'])(
    '%s 之后剩余项暂停且不自动发送',
    async (reason) => {
      const { result, settle } = setup();
      act(() => {
        result.current.handleSend(submission('one'));
      });
      await flushMicrotasks();
      act(() => {
        result.current.handleSend(submission('two'));
        result.current.handleSend(submission('three'));
      });

      await settle(reason);
      expect(mockStart).toHaveBeenCalledTimes(1);
      expect(result.current.queueItems.map((i) => i.status)).toEqual(
        reason === 'error' ? ['failed', 'paused', 'paused'] : ['paused', 'paused'],
      );

      // 后续结算也不得偷偷恢复（paused 只能由用户显式 Continue）
      await settle('completed');
      expect(mockStart).toHaveBeenCalledTimes(1);
    },
  );

  it('发送失败：该项 failed 且可见，入队中的后续项暂停，Conflict 时丢弃会话身份', async () => {
    // 用 deferred 让「失败」发生在第二条已经入队之后（真实时序：
    // 请求在途时用户又提交了一条）。
    const pending = deferred<string>();
    mockStart.mockReturnValueOnce(pending.promise);
    const { result, discardSession } = setup();

    act(() => {
      result.current.handleSend(submission('one'));
    });
    await flushMicrotasks();
    act(() => {
      result.current.handleSend(submission('two'));
    });
    expect(result.current.queueItems.map((i) => i.text)).toEqual(['two']);

    await act(async () => {
      pending.reject(new Error('Conflict: session no longer owned'));
      await flushMicrotasks();
    });

    expect(discardSession).toHaveBeenCalledTimes(1);
    const items = result.current.queueItems;
    // 失败项保留在队列里（含原因），剩余 queued 项暂停等用户处理
    expect(items[0]).toMatchObject({ text: 'one', status: 'failed' });
    expect(items[0].error).toContain('Conflict');
    expect(items[1]).toMatchObject({ text: 'two', status: 'paused' });
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  it('streamed provider failure keeps prompt text visible and retries it', async () => {
    const { result, setModelId } = setup({ modelId: 'old-provider/model' });
    act(() => result.current.handleSend(submission('implement this')));
    await flushMicrotasks();
    expect(mockStart).toHaveBeenCalledTimes(1);

    act(() => result.current.onTurnFailed('当前模型余额不足，请切换模型后重试。'));
    expect(storedQueue()).toMatchObject([
      {
        text: 'implement this',
        status: 'failed',
        modelId: 'old-provider/model',
        error: '当前模型余额不足，请切换模型后重试。',
      },
    ]);

    setModelId('new-provider/model');
    act(() => result.current.retryFailed(storedQueue()[0].id));
    await flushMicrotasks();
    expect(mockStart).toHaveBeenCalledTimes(2);
    expect(mockStart.mock.calls[1][0]).toMatchObject({
      prompt: 'implement this',
      modelId: 'new-provider/model',
    });
  });

  it('multiTurn=false：运行中提交不入自动队列，返回 false（草稿保留）且留下可见副本', () => {
    const { result } = setup({ multiTurn: false, streaming: true });

    let accepted = true;
    act(() => {
      accepted = result.current.handleSend(submission('not queued'));
    });

    expect(accepted).toBe(false);
    expect(mockStart).not.toHaveBeenCalled();
    expect(result.current.queueItems[0]).toMatchObject({ status: 'failed' });
    expect(result.current.queueItems[0].error).toBe(MULTI_TURN_UNSUPPORTED);
  });

  it('recovering / 空文本不接受提交', () => {
    const restoring = setup({ restoring: true });
    let accepted = true;
    act(() => {
      accepted = restoring.result.current.handleSend(submission('during restore'));
    });
    expect(accepted).toBe(false);
    expect(restoring.result.current.queueItems).toEqual([]);

    const normal = setup();
    let blank = true;
    act(() => {
      blank = normal.result.current.handleSend({ promptText: '   ', files: [] });
    });
    expect(blank).toBe(false);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('continueQueue：resume 暂停项后继续 pump', async () => {
    const { result, settle } = setup();
    act(() => {
      result.current.handleSend(submission('one'));
    });
    await flushMicrotasks();
    act(() => {
      result.current.handleSend(submission('two'));
    });
    await settle('stopped');

    expect(result.current.queuePaused).toBe(true);
    act(() => {
      result.current.continueQueue();
    });
    await flushMicrotasks();

    expect(mockStart).toHaveBeenCalledTimes(2);
    expect(mockStart.mock.calls[1][0].prompt).toBe('two');
  });

  it('发送前等待在途会话获取：ensureSession 未落定不发 agent_stream，落定后带该 sid 续聊', async () => {
    const pendingSession = deferred<string>();
    const { result, ensureSession, sessionIdRef } = setup();
    mockStart.mockResolvedValueOnce('sid-opened');
    ensureSession.mockImplementationOnce(() =>
      pendingSession.promise.then((sid) => {
        sessionIdRef.current = sid;
        return sid;
      }),
    );

    act(() => {
      result.current.handleSend(submission('first'));
    });
    await flushMicrotasks();
    expect(ensureSession).toHaveBeenCalledTimes(1);
    expect(mockStart).not.toHaveBeenCalled();

    // 等待会话获取期间再次提交：必须入队，不能并发起第二次发送。
    act(() => {
      result.current.handleSend(submission('second'));
    });
    expect(result.current.queueItems.map((i) => i.text)).toEqual(['second']);

    await act(async () => {
      pendingSession.resolve('sid-opened');
      await flushMicrotasks();
    });

    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockStart.mock.calls[0][0]).toMatchObject({
      prompt: 'first',
      sessionId: 'sid-opened',
    });
    // 首条仍未结算，第二条仍排在后头
    expect(storedQueue().map((i) => i.text)).toEqual(['second']);
  });

  it('会话获取失败：项标 failed、后续项暂停、不发 agent_stream', async () => {
    const pending = deferred<string>();
    const { result, ensureSession } = setup();
    ensureSession.mockReturnValueOnce(pending.promise);

    act(() => {
      result.current.handleSend(submission('one'));
      result.current.handleSend(submission('two'));
    });
    await flushMicrotasks();
    expect(mockStart).not.toHaveBeenCalled();

    await act(async () => {
      pending.reject(new Error('ipc down'));
      await flushMicrotasks();
    });

    expect(mockStart).not.toHaveBeenCalled();
    const items = result.current.queueItems;
    expect(items[0]).toMatchObject({
      text: 'one',
      status: 'failed',
      error: 'Error: ipc down',
    });
    expect(items[1]).toMatchObject({ text: 'two', status: 'paused' });
    expect(result.current.queuePaused).toBe(true);
  });

  it('会话身份在请求在途期间被替换：不视为成功，项标 failed 并暂停', async () => {
    let current = true;
    const pending = deferred<string>();
    mockStart.mockReturnValueOnce(pending.promise);
    const { result, isCurrent } = setup();
    isCurrent.mockImplementation(() => current);

    act(() => {
      result.current.handleSend(submission('one'));
    });
    await flushMicrotasks();
    expect(mockStart).toHaveBeenCalledTimes(1);

    current = false;
    await act(async () => {
      pending.resolve('s1');
      await flushMicrotasks();
    });

    expect(result.current.queueItems[0]).toMatchObject({
      text: 'one',
      status: 'failed',
    });
    expect(result.current.queueItems[0].error).toContain('会话身份已被替换');
  });

  it('removeQueued 删除单条，不触发发送', async () => {
    const { result } = setup({ streaming: true });
    act(() => {
      result.current.handleSend(submission('one'));
    });
    const id = result.current.queueItems[0].id;

    act(() => {
      result.current.removeQueued(id);
    });
    await flushMicrotasks();

    expect(result.current.queueItems).toEqual([]);
    expect(mockStart).not.toHaveBeenCalled();
  });
});
