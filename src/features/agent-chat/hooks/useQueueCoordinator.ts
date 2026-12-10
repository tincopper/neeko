import { useCallback, useEffect, useRef } from 'react';

import type { AgentChatQueuedPrompt } from '@/shared/types/tab';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { startAgentChat } from '../api/agentChatApi';
import type { ComposerSubmission } from '../components/composer/submitComposer';
import { nextBlockId, nextMsgId, type ChatMessage } from '../components/messageModel';
import type { TurnSettlement } from '../types';
import { formatChatTime } from '../utils/chatFormat';

import { readQueuedPrompts, useCommandQueue } from './useCommandQueue';

/**
 * 一次回合的**终态**（单一结算入口）。
 *
 * `turn_end` 只给 `completed | stopped | error`；`session_done` 映射成
 * `disconnected`（会话没了，后面的 prompt 不能自动投递）。
 */
export type { TurnSettlement };

/** 能力位为 false / 未知时，运行中提交的可见原因（fail-closed，不建假队列）。 */
export const QUEUEING_UNAVAILABLE = '当前 agent 不支持运行中排队，请等待本轮结束';

export interface QueueCoordinator {
  /** 提交一次 composer 内容。`false` = 未接受（草稿由 composer 保留）。 */
  handleSend: (submission: ComposerSubmission) => boolean;
  queueItems: AgentChatQueuedPrompt[];
  /** 有 `paused` 项（UI 据此显示 Continue）。 */
  queuePaused: boolean;
  removeQueued: (id: string) => void;
  /** 显式继续：`paused → queued` 后若空闲立即发送。 */
  continueQueue: () => void;
  /** 回合结算（由 `useTurnStream` 的唯一回调调用）。 */
  onTurnSettled: (reason: TurnSettlement) => void;
  /** 会话失效（Stop / 切 agent / 恢复接管）：暂停队列，不清队列。 */
  onSessionInvalidated: () => void;
}

/**
 * prompt 队列的**唯一调度点**：提交 → 立即发送或入队 → 回合结算 → 发送队首。
 *
 * # 为什么单独抽出来
 *
 * 「运行中提交」过去在 `useAgentChat.handleSend` 里直接 `return` —— 文字被
 * `submitComposer` 清掉、请求没发出、用户没有任何提示（静默丢失）。而队列消费
 * 不能散落在 `turn_end` / `session_done` / error / stop 四处各自触发一次：同一次
 * 回合结束会连续到达两个事件，分开触发就会把同一条 prompt 发两遍。
 *
 * 因此这里只暴露一个 `onTurnSettled`，`useTurnStream` 把两种终态事件都归给它。
 *
 * # 去重靠 in-flight 引用，不靠 `streaming` state
 *
 * `setStreaming(false)` 是异步的：`turn_end` 处理函数在同一帧里刚把它写 false，
 * 读到的 props 仍是 `true`。若用 props 判「能不能发下一条」，FIFO 会在第一次
 * 结算后永久停住。所以「正在发」用同步 ref 记账，props 只用于 UI。
 *
 * # 失败不自动无限重试
 *
 * 发送失败 → 该项 `failed` 插回队首 + 剩余项 `paused`。用户能看见发生了什么，
 * 且必须显式 Continue 才会继续 —— 否则一个必失败的 prompt 会把整条队列刷成
 * 请求风暴。
 */
export function useQueueCoordinator(params: {
  tabKey: string;
  tabId: string;
  /** 渲染值：tab data 上的队列。 */
  items: AgentChatQueuedPrompt[];
  workspace: WorkspaceSession;
  /** 落定后的 agent id（`useChatAgents().selectedAgent.id`）。 */
  agentId: string;
  modelId: string | undefined;
  /** skills 的唯一读点（入队时快照，回合结束后不再重读）。 */
  toRequestSkills: () => string[];
  sessionIdRef: React.MutableRefObject<string | undefined>;
  /** 会话 owner 的唯一身份写入点（含 pending event drain）。 */
  bindSession: (sid: string) => boolean;
  /** 会话 owner 的丢弃动作（Stop / continuation conflict 后不能继续持有死 id）。 */
  discardSession: () => void;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setStreaming: (value: boolean) => void;
  /** 兼容旧纯文本草稿（发出去之后清空）。 */
  setInput: (value: string) => void;
  /** 话轮账本重置（`useTurnStream().reset`）。 */
  resetTurn: () => void;
  /** `SessionStart.capabilities.multi_turn`（缺省 false = fail-closed）。 */
  multiTurn: boolean;
  /** 恢复中：composer 已被隐藏，这里再挡一次（防外部投递绕过 UI）。 */
  restoring: boolean;
  /** 当前是否在跑（渲染值；同步判定用内部 ref）。 */
  streaming: boolean;
}): QueueCoordinator {
  const {
    tabKey,
    tabId,
    items,
    workspace,
    agentId,
    modelId,
    toRequestSkills,
    sessionIdRef,
    bindSession,
    discardSession,
    setMessages,
    setStreaming,
    setInput,
    resetTurn,
    multiTurn,
    restoring,
    streaming,
  } = params;

  const queue = useCommandQueue({ tabKey, tabId, items });
  const { enqueue, beginNext, fail, pauseAll, resume, remove } = queue;

  /** 有一次 dispatch 在路上（同步判据，见上方 docstring）。 */
  const busyRef = useRef(false);
  const streamingRef = useRef(streaming);
  const restoringRef = useRef(restoring);
  /** 请求地址取**发起时刻**的值（`workspace` 对象每次渲染可能重建）。 */
  const workspaceRef = useRef(workspace);

  // Ref 镜像集中同步（前端架构约定 3：所有 ref 在同一个 effect 里同步）。
  useEffect(() => {
    streamingRef.current = streaming;
    restoringRef.current = restoring;
    workspaceRef.current = workspace;
  }, [streaming, restoring, workspace]);

  const appendSystemMessage = useCallback(
    (text: string) => {
      setMessages((prev) => [
        ...prev,
        { id: nextMsgId(), role: 'system', blocks: [{ kind: 'text', id: nextBlockId(), text }] },
      ]);
    },
    [setMessages],
  );

  /**
   * 发送队首。所有发送（即时与排队）都走这里，因此「用户消息 / streaming /
   * 话轮重置 / 失败回写」只有一份实现。
   */
  const pump = useCallback(() => {
    if (busyRef.current || streamingRef.current || restoringRef.current) return;
    const pending = readQueuedPrompts(tabKey, tabId);
    // 有空位但不该消费：`paused` 是用户的显式暂停，`failed` 只等用户处理。
    if (pending.length === 0 || pending.some((item) => item.status === 'paused')) return;

    const item = beginNext();
    if (!item) return;

    const target = workspaceRef.current;
    if (item.agentId !== agentId || item.workspaceKey !== target.key) {
      // 地址已变（切 agent / 切 workspace）：不自动转投到新上下文，标记可见原因。
      fail(item, '队列项属于其他 agent / workspace，未自动发送');
      return;
    }

    busyRef.current = true;
    streamingRef.current = true;
    setMessages((prev) => [
      ...prev,
      {
        id: nextMsgId(),
        role: 'user',
        blocks: [{ kind: 'text' as const, id: nextBlockId(), text: item.text }],
        ts: formatChatTime(new Date()),
      },
    ]);
    setInput('');
    setStreaming(true);
    resetTurn();

    void startAgentChat({
      agentId: item.agentId,
      workspace: target,
      prompt: item.text,
      files: item.files,
      skills: item.skills,
      mode: 'auto',
      sessionId: sessionIdRef.current,
      modelId: item.modelId,
    })
      .then((sid) => {
        if (bindSession(sid)) return;
        // 会话身份在 await 期间被换代（切 agent / 另一次恢复）：这轮作废。
        busyRef.current = false;
        streamingRef.current = false;
        setStreaming(false);
        fail(item, '会话身份已被替换，本条未提交');
        pauseAll();
        appendSystemMessage('⚠ 启动会话失败: 会话身份已被替换');
      })
      .catch((err: unknown) => {
        const message = String(err);
        busyRef.current = false;
        streamingRef.current = false;
        setStreaming(false);
        // 后端对失效 session 的续写返回 Conflict：前端不能继续持有这个死 id
        //（否则下一条还会带着它去「续写」，后端静默新建会话）。
        if (message.includes('Conflict')) discardSession();
        fail(item, message);
        pauseAll();
        appendSystemMessage(`⚠ 启动会话失败: ${message}`);
      });
  }, [
    tabKey,
    tabId,
    agentId,
    sessionIdRef,
    bindSession,
    discardSession,
    setMessages,
    setStreaming,
    setInput,
    resetTurn,
    beginNext,
    fail,
    pauseAll,
    appendSystemMessage,
  ]);

  const handleSend = useCallback<QueueCoordinator['handleSend']>(
    (submission) => {
      const text = submission.promptText.trim();
      // 空内容、恢复中都**不接受**：返回 false 让 composer 保留草稿。
      if (!text || restoringRef.current) return false;
      const snapshot = {
        text,
        files: submission.files,
        skills: toRequestSkills(),
        agentId,
        modelId,
        workspaceKey: workspaceRef.current.key,
      };
      if (streamingRef.current) {
        if (multiTurn) {
          enqueue(snapshot);
          return true;
        }
        // 能力未知/不支持：不建自动队列，但也不静默丢 —— 队列里留一条可见的
        // `failed` 副本，草稿同时保留（返回 false）。
        enqueue(snapshot, { status: 'failed', error: QUEUEING_UNAVAILABLE });
        return false;
      }
      enqueue(snapshot);
      pump();
      return true;
    },
    [agentId, modelId, toRequestSkills, multiTurn, enqueue, pump],
  );

  const onTurnSettled = useCallback(
    (reason: TurnSettlement) => {
      busyRef.current = false;
      // 结算即「这一轮结束了」：同一帧里 state 还没刷新，同步值先落。
      streamingRef.current = false;
      if (reason === 'completed') {
        pump();
        return;
      }
      // stopped / error / disconnected：保留队列但停止自动消费（用户显式 Continue）。
      pauseAll();
    },
    [pump, pauseAll],
  );

  const onSessionInvalidated = useCallback(() => {
    busyRef.current = false;
    pauseAll();
  }, [pauseAll]);

  const continueQueue = useCallback(() => {
    resume();
    pump();
  }, [resume, pump]);

  const removeQueued = useCallback(
    (id: string) => {
      remove(id);
    },
    [remove],
  );

  return {
    handleSend,
    queueItems: items,
    queuePaused: items.some((item) => item.status === 'paused'),
    removeQueued,
    continueQueue,
    onTurnSettled,
    onSessionInvalidated,
  };
}
