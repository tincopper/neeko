import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useCallback, useEffect, useRef, useState } from 'react';

import { AGENT_CHAT_EVENT } from '@/shared/events';
import type { SequencedEvent } from '@/shared/types/agentChat';
import type { AgentChatTabData } from '@/shared/types/tab';
import { safeUnlisten } from '@/shared/utils/safeUnlisten';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { approveAgentCall, sendAgentInput } from '../api/agentChatApi';
import { loadCachedMessages } from '../components/messageCache';
import {
  appendDelta,
  nextBlockId,
  nextMsgId,
  type ChatMessage,
  type CtxInfo,
} from '../components/messageModel';
import type { PendingApproval, TurnSettlement } from '../types';

import { useAgentSessionLifecycle } from './useAgentSessionLifecycle';
import { useChatAgents } from './useChatAgents';
import { useChatAttachments } from './useChatAttachments';
import { useChatRestore } from './useChatRestore';
import { useDeltaBatcher, type PendingDelta } from './useDeltaBatcher';
import { useLiveSessionActivity } from './useLiveSessionActivity';
import { useMessagesCacheSync } from './useMessagesCacheSync';
import { useMockChatFeed } from './useMockChatFeed';
import { useModelSelection } from './useModelSelection';
import { usePendingEventDrain } from './usePendingEventDrain';
import { useQueueCoordinator } from './useQueueCoordinator';
import { useQueueSink } from './useQueueSink';
import { useSelectedModel } from './useSelectedModel';
import { useSessionConfigOptions } from './useSessionConfigOptions';
import { useSessionLevelEvents } from './useSessionLevelEvents';
import { useTurnStream } from './useTurnStream';
import { useVisibleChatSession } from './useVisibleChatSession';

export interface UseAgentChatParams {
  tabKey: string;
  tabId: string;
  /** 执行地址（理由见 `StreamChatRequest.workspace`）。 */
  workspace: WorkspaceSession;
  data: AgentChatTabData;
  /** 是否启用 mock 模式（开发/演示用）。 */
  mockMode: boolean;
}

/**
 * Agent Chat 数据流域 hook —— 会话状态、事件流处理与后端交互的唯一入口。
 * 组件层（AgentChatTabView）只保留 DOM refs、滚动跟随与 JSX 布局。
 */
export function useAgentChat({ tabKey, tabId, workspace, data, mockMode }: UseAgentChatParams) {
  const { agentId, sessionId: initialSessionId, modelId: initialModelId } = data;
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadCachedMessages(tabId) ?? []);

  // 流式增量 rAF 批处理：text/reasoning delta 合并为一个动画帧 flush，避免逐 token 全量 setState
  const { push: pushDelta, flush: flushDeltas } = useDeltaBatcher(
    useCallback((deltas: PendingDelta[]) => {
      setMessages((prev) => {
        let next = prev;
        for (const d of deltas) {
          next = appendDelta(next, d.kind, d.delta);
        }
        return next;
      });
    }, []),
  );
  const [input, setInput] = useState('');
  // 文件不走这里（见 handleSend 的文档投影）；只剩 skill 槽。
  const { skillCount, toRequestSkills } = useChatAttachments();
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [streaming, setStreaming] = useState(false);
  // 可对话 agent 列表 + 选中项派生（只读，与消息流无关）。
  const { chatAgents, selectedAgent } = useChatAgents(agentId);
  // 选中模型的状态 + 跨 tab 切换持久化 + 切 agent 时的清理（见该 hook 文档）。
  const {
    selectedModel,
    setSelectedModel,
    clear: clearSelectedModel,
  } = useSelectedModel(tabKey, tabId, initialModelId);
  const {
    options: sessionConfigOptions,
    availability,
    commandsEnabled,
    multiTurn,
    replace: replaceConfigOptions,
    applySessionStart,
    setOption: setConfigOption,
    reset: resetConfigOptions,
  } = useSessionConfigOptions(() => sessionIdRef.current);
  /** 会话上下文：后端解析出的执行根 + 回显的执行地址。 */
  const [ctxInfo, setCtxInfo] = useState<CtxInfo | null>(null);

  // 系统消息追加内聚在 useSessionLevelEvents（唯一消费者）；这里传 state setter。
  const {
    handle: sessionLevelHandle,
    state: { pendingUserInput, setPendingUserInput, proposedPlan, contextWindow },
  } = useSessionLevelEvents({
    onContextInit: setCtxInfo,
    flushDeltas,
    setStreaming,
    setMessages,
  });

  // 切换 **agent** 时清空 sessionId：复用旧会话会把新 agent 的请求路由过去
  // ——日志实证：agent 切到 opencode 后 agent_stream 仍继续了 mockAgent 的旧会话。
  //
  // **模型变化不清空**，两个理由：
  //
  // 1. 切模型有自己的通道：`modelId` 随 `Turn` 传给后端（`agent_stream` 的
  //    `req.model_id`），后端走 `SetConfigOption` 在同一会话内切换。换会话
  //    既非必要，也会丢掉已经积累的上下文。
  // 2. 清空会被「自动落位」误触发：`SessionStart` 带 `config_options`（模型列表），
  //    首次到达时 `useSelectedModelSync` 会把它填成首个模型 —— 若把模型纳入
  //    清空判据，这第一次自动选中就会把刚拿到的 `sessionId` 清掉，于是后续
  //    所有 `text_delta` 都因 sid 不匹配被丢弃，界面停在 thinking。
  // 消息缓存同步 / 通知可见性事实源上报（两个单职责小 hook，见各自文件头）。
  useMessagesCacheSync(tabId, messages);
  useVisibleChatSession(data.sessionId);
  // 视图重挂载时用**后端 live 快照**恢复「还在跑」的指示（见该 hook 的 docstring）。
  // 卸载不再结束会话（见下），所以本地 `streaming` 归零后需要这份事实把它拉回来。
  useLiveSessionActivity({ sessionId: data.sessionId, setStreaming });

  // 暂存/消费「会话 id 赋值之前到达」的事件（见该 hook 文档）。
  const { buffer: bufferPending, drain: drainPending, setApplier } = usePendingEventDrain();

  // 会话生命周期（agent 变了就换会话 + 预开静默会话）抽成子 hook：
  // 本文件贴着 ratchet 线，且那段逻辑与消息流无耦合。落定后的 agent id 必须
  // 给生命周期与模型列表（`data.agentId` 新建 tab 时为空）。
  const settled = selectedAgent.id;
  // coordinator 的稳定动作容器：它要在 `useTurnStream` / 生命周期之后才创建（三者的
  // 依赖是反向的），但生命周期（切 agent）与话轮流（回合终结）都必须能调到它。
  // 写入点在下方 coordinator 创建之后的单一个 effect（不在渲染期写 ref）。
  const queueActionsRef = useQueueSink();
  // `useCallback` 必需：lifecycle 的切换 effect 把 `onAgentChanged` 排除在依赖外
  //（「由调用方保证稳定」）。内联箭头会让那条 effect 每渲染都跑一遍。
  const handleAgentChanged = useCallback(() => {
    resetConfigOptions();
    // 旧 agent 的模型 id 对新 agent 可能不存在，且会被当成 `modelId` 传给
    // `agent_chat_open`（ACP 在 create() 里预切）—— 必须一并丢掉。
    clearSelectedModel();
    // 切 agent 会 discard 旧会话（事件不再属于当前 session）；本地「正在跑」与
    // 待处理面板必须同时归零，否则旧会话的事件被过滤后 streaming 会永远停在 true。
    setStreaming(false);
    setPendingApproval(null);
    setPendingUserInput(null);
    // 队列项属于旧 agent：暂停（不清空 —— 用户还能看到/删除），绝不自动转投。
    queueActionsRef.current.onSessionInvalidated();
  }, [resetConfigOptions, clearSelectedModel]);
  const {
    sessionIdRef,
    discardSession,
    prepareExternalSession,
    bindSession,
    abortExternalSession,
    isCurrent,
  } = useAgentSessionLifecycle({
    agentId: settled,
    workspace,
    tabKey,
    tabId,
    initialSessionId,
    modelId: selectedModel?.id,
    onAgentChanged: handleAgentChanged,
    flushPendingEvents: drainPending,
  });

  const unlistenRef = useRef<UnlistenFn | null>(null);
  const { models, selectModel } = useModelSelection({
    agentId: settled,
    sessionConfigOptions,
    availability,
    selectedModel,
    setSelectedModel,
    setConfigOption,
  });

  // 唯一回合结算入口 → 队列调度器（身份经 ref 固定，见 `queueActionsRef`）。
  // 单独声明而不是内联进参数：它是一支 hook 调用，放在参数位置骗不过读者。
  const handleTurnSettled = useCallback((reason: TurnSettlement) => {
    queueActionsRef.current.onTurnSettled(reason);
  }, []);

  const turnStream = useTurnStream({
    setMessages,
    setStreaming,
    flushDeltas,
    pushDelta,
    setPendingApproval,
    sessionIdRef,
    onTurnSettled: handleTurnSettled,
  });

  const applyEvent = useCallback(
    (seqEv: SequencedEvent) => {
      const ev = seqEv;
      // 话轮流（turn_* / tool_* / command_run / session_done）先处理。
      if (turnStream.handle(ev)) return;
      // 会话级状态（跨话轮存活）：上下文 / 用户输入 / 计划 / 用量 / 错误。
      if (sessionLevelHandle(ev)) return;
      switch (ev.type) {
        case 'session_start':
          // 整个能力快照（config + commands）的唯一消费点在 useSessionConfigOptions。
          applySessionStart(ev.capabilities, ev.config_options);
          break;
        case 'config_option_update':
          // agent 主动变更（如 rate limit fallback 换模型）。协议要求视为**全量**：
          // 整体替换，不做局部 patch —— 换模型可能连带改变 thought_level 的可选项。
          replaceConfigOptions(ev.config_options);
          break;
        default:
          break;
      }
    },
    // **依赖只允许稳定引用**（§15）：把 `sessionLevel` 整个容器放进来会让
    // `meta` 事件（每个话轮都发）触发 listen 重注册 —— 那正是「模型列表永久
    // 停在 loading」的成因。
    [replaceConfigOptions, applySessionStart, turnStream, sessionLevelHandle],
  );

  // 让 `flushPendingEvents`（定义在前）总能拿到最新的 applyEvent。
  // 必须放 effect 里：渲染期调用副作用在 StrictMode 下会执行两次，且将来
  // 若 `setApplier` 内部加了 setState，就变成实质的渲染期写状态。
  useEffect(() => {
    setApplier(applyEvent);
  }, [applyEvent, setApplier]);

  useEffect(() => {
    let disposed = false;
    void (async () => {
      // 方案 B1（合帧）：Rust 侧 bridge 按 16ms 窗口聚合 emit 数组（一次事件
      // = 一次 evaluateJavaScript，macOS 上 Tauri 事件送达即 eval），payload
      // 可能为 SequencedEvent[]（合帧）或单条 SequencedEvent（错误/边界），
      // 这里统一归一为数组顺序应用（reducer 按 seq 幂等，顺序即正确时序）。
      const unlisten = await listen<SequencedEvent[] | SequencedEvent>(
        AGENT_CHAT_EVENT,
        (event) => {
          const evs = Array.isArray(event.payload) ? event.payload : [event.payload];
          for (const seqEv of evs) {
            const sid = sessionIdRef.current;
            if (sid) {
              if (seqEv.session_id === sid) applyEvent(seqEv);
            } else {
              bufferPending(seqEv);
            }
          }
        },
      );
      if (disposed) {
        safeUnlisten(unlisten)();
      } else {
        unlistenRef.current = safeUnlisten(unlisten);
      }
    })();
    return () => {
      disposed = true;
      unlistenRef.current?.();
      unlistenRef.current = null;
    };
  }, [applyEvent]);

  // Mock 演示模式的接线（置 streaming + 回放假事件序列）—— 与真实流共用 applyEvent reducer。
  useMockChatFeed({
    mockMode,
    sessionId: data.sessionId,
    workspace,
    applyEvent,
    sessionIdRef,
    turnStartRef: turnStream.refs.turnStart,
    turnCountsRef: turnStream.refs.turnCounts,
    turnToolsRef: turnStream.refs.turnTools,
    setStreaming,
  });

  // **视图卸载不结束会话**：会话的生死由 tab（`agentChatTabCleanup` / 关 tab）与应用退出
  //（`session_lifecycle`）决定，与「当前是否在看这个 tab」无关。卸载时 cancel 会让切 tab
  // 变成「杀掉 agent」，回来只能新建会话（上下文全丢）。代价：视图不可见期间到达的
  // 流式事件没有监听者，回来后无法回放（PRD 的已知限制）。

  // 发送 / 排队 / 回合结算的整块逻辑住在 coordinator（`useQueueCoordinator`）：
  // 本 hook 只负责装配依赖并把返回值透传给视图。发送的**唯一实现**因此只有一份
  //（即时发送与队列续发同一条 dispatch 路径）。

  const handleApproval = useCallback(
    async (allow: boolean) => {
      const pending = pendingApproval;
      if (!pending) return;
      setPendingApproval(null);
      const sid = sessionIdRef.current;
      if (!sid) return;
      try {
        await approveAgentCall(sid, pending.callId, allow);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: nextMsgId(),
            role: 'system',
            blocks: [
              {
                kind: 'text' as const,
                id: nextBlockId(),
                text: `⚠ 审批失败: ${String(err)}`,
              },
            ],
          },
        ]);
      }
    },
    [pendingApproval],
  );

  const handleAllowSession = useCallback(() => {
    const pending = pendingApproval;
    if (!pending) return;
    turnStream.autoApproveTools.current.add(pending.tool);
    setPendingApproval(null);
    void handleApproval(true);
  }, [pendingApproval, handleApproval]);

  const handleCancelTurn = useCallback(() => {
    setPendingApproval(null);
    setPendingUserInput(null);
    setStreaming(false);
    // 取消审批 / 本轮流：队列保留可见但暂停自动消费（不自动替用户发下一条）。
    queueActionsRef.current.onSessionInvalidated();
    // 后端 `agent_stream_cancel` 会 unregister：那条 id 之后不可续写。这里与 Stop
    // 同语义，必须走 `discardSession`（cancel + 清 ref/tab），否则下一条 prompt
    // 会带着死 id 去"续写"并得到 continuation conflict。
    discardSession();
  }, [discardSession]);

  const handleUserInput = useCallback(
    async (text: string) => {
      const pending = pendingUserInput;
      if (!pending) return;
      setPendingUserInput(null);
      const sid = sessionIdRef.current;
      if (!sid) return;
      try {
        await sendAgentInput(sid, pending.turnId, text);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: nextMsgId(),
            role: 'system',
            blocks: [
              {
                kind: 'text' as const,
                id: nextBlockId(),
                text: `⚠ 发送澄清失败: ${String(err)}`,
              },
            ],
          },
        ]);
      }
    },
    [pendingUserInput],
  );

  /**
   * Stop：取消当前回合，并**丢弃前端会话身份**。
   *
   * 后端 `agent_stream_cancel` 会 `manager.unregister`，那个 id 之后不可续写 ——
   * 前端若继续持有它，下一条 prompt 会带着死 id 去「续写」，后端 `owns()` 失败后
   * 静默新建会话（用户看到的是「接着上一轮」的假象）。所以 Stop 后走
   * `discardSession`（cancel + 清 ref/tab），队列同时暂停、保留可见。
   */
  const handleStop = useCallback(() => {
    queueActionsRef.current.onSessionInvalidated();
    setStreaming(false);
    discardSession();
  }, [discardSession]);

  // ── 会话恢复（历史列表 + 恢复执行 + Histor 入口一次性恢复）─────────────
  // 整组抽成子 hook：它与消息流只有「写 messages / 请求会话身份」两个接触点；会话身份
  // 的写入方是 lifecycle 的 `bindSession`（owner 注入，恢复不直写 `sessionIdRef`）。
  const {
    resumableList,
    resumableLoading,
    loadResumableList,
    restoreConversation,
    restoring,
    restoreError,
    retryRestore,
  } = useChatRestore({
    workspace,
    tabKey,
    tabId,
    fallbackAgentId: selectedAgent.id,
    resumeConversationId: data.resumeConversationId,
    resumeNativeSessionId: data.resumeNativeSessionId,
    setMessages,
    setSelectedModel,
    prepareExternalSession,
    bindSession,
    abortExternalSession,
    isCurrent,
  });

  // ── 发送 / 排队 / 回合结算 ──────────────────────────────────────────
  // 即时发送与队列续发共用同一个 dispatch（见 `useQueueCoordinator`）。
  const queue = useQueueCoordinator({
    tabKey,
    tabId,
    items: data.queuedPrompts ?? [],
    workspace,
    agentId: settled,
    modelId: selectedModel?.id,
    toRequestSkills,
    sessionIdRef,
    bindSession,
    discardSession,
    setMessages,
    setStreaming,
    setInput,
    resetTurn: turnStream.reset,
    multiTurn,
    restoring,
    streaming,
  });

  // 生命周期与话轮流在 coordinator 之前创建（依赖方向），通过 ref 拿到它的动作。
  // ref 写入集中在单一个 effect（前端架构约定 3）。
  useEffect(() => {
    queueActionsRef.current = {
      onTurnSettled: queue.onTurnSettled,
      onSessionInvalidated: queue.onSessionInvalidated,
    };
  }, [queue.onTurnSettled, queue.onSessionInvalidated]);

  return {
    // 会话状态
    messages,
    streaming,
    /** 话轮账本 refs —— `useWorkingStatus`（回合指示器）读已进行时长与活动工具。 */
    turnStartRef: turnStream.refs.turnStart,
    turnToolsRef: turnStream.refs.turnTools,
    pendingApproval,
    pendingUserInput,
    proposedPlan,
    contextWindow,
    ctxInfo,
    // composer 态
    input,
    setInput,
    skillCount,
    // agent/model 选择态
    chatAgents,
    models,
    selectedModel,
    setSelectedModel,
    selectModel,
    sessionConfigOptions,
    modelAvailability: availability,
    handleSetConfigOption: setConfigOption,
    commandsEnabled,
    multiTurn,
    selectedAgent,
    // actions
    handleSend: queue.handleSend,
    handleApproval,
    handleAllowSession,
    handleCancelTurn,
    handleUserInput,
    handleStop,
    // 队列（运行中投递意图）
    queueItems: queue.queueItems,
    queuePaused: queue.queuePaused,
    removeQueued: queue.removeQueued,
    continueQueue: queue.continueQueue,
    // 会话恢复（方案 C+）
    resumableList,
    resumableLoading,
    loadResumableList,
    restoreConversation,
    restoring,
    restoreError,
    retryRestore,
  };
}
