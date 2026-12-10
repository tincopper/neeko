import { useCallback, useEffect, useRef } from 'react';

import { useEditorStore } from '@/shared/store/editorStore';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { cancelAgentStream, openAgentChat } from '../api/agentChatApi';

/**
 * 会话生命周期：**agent 变了就换会话**，并为新 agent 预先开一个静默会话。
 *
 * # 为什么选中 agent 就要开会话
 *
 * 模型 / 推理档位 / 模式都只存在于会话的 `configOptions` 里。等用户发第一条
 * 消息才建会话，这几个选择器会先缺席、发完消息再突然出现 —— 体验割裂。
 * 先开一个静默会话（不发 prompt）就能让工具条在选中那一刻就是完整的；
 * 随后的 `agent_stream` 会走续聊分支复用同一个会话。
 *
 * # 为什么清空判据只看 agent
 *
 * 切模型有独立通道：`modelId` 随 `Turn` 传给后端，在**同一会话内**切换。
 * 把模型纳入判据会与「自动落位」形成死锁：`SessionStart` 带 `config_options`
 * → `useSelectedModelSync` 填成首个模型 → 判据命中 → 刚拿到的 `sessionId`
 * 被清空 → 后续 `text_delta` 全部因 sid 不匹配被丢弃，界面停在 thinking。
 * （ACP 侥幸没踩到：它的 `SessionStart` 早于 sid 赋值到达。）
 *
 * # 为什么会话身份必须只有一个写入口
 *
 * 静默开会话、普通发送、历史恢复三条异步链都会产生「当前的 session id」。
 * 各自直写 `sessionIdRef` 时，先发出、后返回的那条链会覆盖新会话 —— 真机形态
 * 是「切到 B 之后对话仍走 A 的会话」或「恢复出来的会话被静默会话顶掉」。
 * 因此：**`bindSession` 是唯一写入点**，且每次「开会话」都携带一个
 * [`SessionToken`]（代号 + 目标 agent）；过期的结果在 bind 里被拒并**取消后端会话**
 * （只丢前端 id 会泄漏子进程）。
 */
export interface AgentSessionLifecycle {
  /** 当前会话 id 的可变引用（事件过滤与续聊都用它）。 */
  sessionIdRef: React.MutableRefObject<string | undefined>;
  /** 为新 agent 开一个静默会话（选 agent 时自动调用）。 */
  openSilentSession: () => Promise<void>;
  /** 丢弃当前会话（通知后端停掉 + 清本地身份）。恢复外部目标会话前也用。 */
  discardSession: () => void;
  /**
   * 预置「当前 agent」基线，使紧接着的切换 effect **不要**清空会话。
   *
   * 恢复历史会话时用：先外部 `updateTab` 了 agentId，再拿到 resume 的 sessionId；
   * 若不清基线，effect 会把刚恢复的会话当成「旧 agent 的」清掉。
   */
  primeAgentBaseline: (agentId: string) => void;
  /**
   * 开始一次「外部会话接管」（历史恢复）：换代 → 收掉旧会话 → 抑制这一次
   * agent 变化的静默开会话 → 返回本次操作的代号。
   */
  prepareExternalSession: (agentId: string) => SessionToken;
  /**
   * **唯一**的会话身份写入点：写 `sessionIdRef` + tab data，并消费暂存事件。
   *
   * `token` 已过期（代号变了 / agent 不是当前 agent）时不写，且把刚建出来的
   * `sid` 交还后端 —— 返回 `false`。恢复流程据此判断「这次恢复作废」。
   */
  bindSession: (sid: string, token?: SessionToken) => boolean;
  /**
   * 放弃一次外部接管：代号仍是当前代号时清空绑定（`sessionIdRef` + tab data）
   * 并收掉后端会话。**不误伤**更新后的会话（代号已变 → 直接返回）。
   */
  abortExternalSession: (token: SessionToken) => void;
  /** 该 token 是否仍是当前代号（恢复流程每跨一个 await 都要问一次）。 */
  isCurrent: (token: SessionToken) => boolean;
}

/**
 * 一次「产生会话身份」的操作的代号。
 *
 * `generation` 是**操作代号**（每次换代 +1），`agentId` 是该次操作的目标 agent。
 * 两者一起判：只比代号会漏掉「agent 变了但没人换代」的路径，只比 agent 会漏掉
 * 「同一 agent 上并发两次恢复」。
 */
export interface SessionToken {
  generation: number;
  agentId: string;
}

export function useAgentSessionLifecycle(params: {
  agentId: string | undefined;
  /** 执行地址（tab 所属工作区单元）：静默会话的 cwd 由它决定。 */
  workspace: WorkspaceSession;
  tabKey: string;
  tabId: string;
  initialSessionId: string | undefined;
  /**
   * 当前用户选择的模型 id（`undefined` = 未选，用 agent 默认）。
   *
   * 由调用方**传入值**而不是 hook 自己读 store：静默会话需要它在 `create()` 时
   * 预切模型（ACP 在握手后就切），但会话生命周期不知道模型是怎么选出来的。
   */
  modelId: string | undefined;
  /** agent 变化时一并清空的东西（如会话配置项）。 */
  onAgentChanged?: () => void;
  /**
   * 把 `sid` 赋值**之前**到达、被暂存的事件应用到 state。
   *
   * 静默会话的 `SessionStart` 在 `await openAgentChat()` 返回之前就 emit 了
   * （后端 `create()` 里发），那时 `sessionIdRef` 还是空 → 事件被调用方暂存。
   * 赋值后不主动消费，它们永远躺在 pending 里 —— 表现是「会话建好了，但
   * 模型列表还是会话外那份（`--list-models`），档位/模式也不出现」。
   */
  flushPendingEvents?: (sid: string) => void;
}): AgentSessionLifecycle {
  const {
    agentId,
    workspace,
    tabKey,
    tabId,
    initialSessionId,
    modelId,
    onAgentChanged,
    flushPendingEvents,
  } = params;
  const sessionIdRef = useRef<string | undefined>(initialSessionId);

  /** 操作代号：只有仍等于它的异步结果可以提交会话身份。 */
  const generationRef = useRef(0);
  /** 当前 agent 的最新值（`bindSession` 在 await 之后才用得上，不能读闭包）。 */
  const agentRef = useRef<string | undefined>(agentId);
  /** 切换 effect 的「上一次 agent」基线。 */
  const prevAgentRef = useRef<string>('');
  /**
   * 有外部会话接管在执行中（值是**目标 agent**）。
   *
   * 期间 agent 落定 **不得**触发「discard + 静默开会话」：那会另起一个后端会话，
   * 与恢复出来的会话互相覆盖（恢复流程的根因之一）。
   */
  const restoreTargetRef = useRef<string | null>(null);

  const primeAgentBaseline = useCallback((next: string) => {
    prevAgentRef.current = next;
  }, []);

  /**
   * 丢弃当前会话：先通知后端收掉，再清本地身份。
   *
   * # 为什么必须 cancel
   *
   * 只把 `sessionId` 置空不会让后端知道这个会话已经废弃：它仍注册在
   * `AgentChatManager`，子进程（或 serve 的 SSE 连接）继续存活，而前端已经
   * 忘掉了 id —— 永远不会再发 `agent_stream_cancel`。反复切换 agent 就是
   * 每次都泄漏一个进程。
   *
   * 三条路径（切 agent / 外部接管前 / 换代）共用它，避免只修一处。
   */
  const discardSession = useCallback(() => {
    const stale = sessionIdRef.current;
    sessionIdRef.current = undefined;
    useEditorStore.getState().updateTab(tabKey, tabId, { sessionId: undefined });
    if (stale) void cancelAgentStream(stale).catch(() => undefined);
  }, [tabKey, tabId]);

  const isCurrent = useCallback(
    (token: SessionToken) => token.generation === generationRef.current,
    [],
  );

  /**
   * 唯一的会话身份写入点。
   *
   * 过期结果必须**取消后端会话**，不能只丢前端 id：那个会话已在
   * `AgentChatManager` 里注册、子进程已起，没人再持有它的 id 就再也收不掉。
   */
  const bindSession = useCallback(
    (sid: string, token?: SessionToken) => {
      if (token && (!isCurrent(token) || token.agentId !== agentRef.current)) {
        void cancelAgentStream(sid).catch(() => undefined);
        return false;
      }
      sessionIdRef.current = sid;
      useEditorStore.getState().updateTab(tabKey, tabId, { sessionId: sid });
      // 本次外部接管已落定：清掉抑制标记。目标 agent 与当前 agent 相同时，
      // 切换 effect 根本不会跑，标记若留在这里会让**下一次**真正的 agent 切换
      // 被静默吞掉（不 discard、不建新会话）。
      if (token && isCurrent(token)) restoreTargetRef.current = null;
      // 会话的 configOptions 就在暂存事件里 —— 不消费它们，模型列表会一直
      // 停留在会话外那份（`--list-models` 的 `provider/model` 复合串）。
      // 恢复路径过去直写 `sessionIdRef`，于是这些事件永久滞留。
      flushPendingEvents?.(sid);
      return true;
    },
    [isCurrent, tabKey, tabId, flushPendingEvents],
  );

  const abortExternalSession = useCallback(
    (token: SessionToken) => {
      if (!isCurrent(token)) return;
      restoreTargetRef.current = null;
      const stale = sessionIdRef.current;
      sessionIdRef.current = undefined;
      useEditorStore.getState().updateTab(tabKey, tabId, { sessionId: undefined });
      if (stale) void cancelAgentStream(stale).catch(() => undefined);
    },
    [isCurrent, tabKey, tabId],
  );

  const prepareExternalSession = useCallback(
    (targetAgentId: string): SessionToken => {
      generationRef.current += 1;
      // 旧会话先收掉：恢复出的是**另一条**后端会话，旧的静默会话留着只会泄漏。
      discardSession();
      // 外部接管的调用方约定：紧接着把 tab 的 agentId 切成目标 agent，
      // 因此这里就把它当作「当前 agent」—— `bindSession` 的 agent 校验依赖它。
      agentRef.current = targetAgentId;
      primeAgentBaseline(targetAgentId);
      restoreTargetRef.current = targetAgentId;
      return { generation: generationRef.current, agentId: targetAgentId };
    },
    [discardSession, primeAgentBaseline],
  );

  /**
   * 为当前 agent 开一个静默会话（不发 prompt）。
   *
   * 失败静默：这只是「提前把选择器填好」的优化，不能因为它在后台报错就打断
   * 用户 —— 发消息时 `agent_stream` 会重新建会话并给出真正的错误。
   */
  const openSilentSession = useCallback(async () => {
    if (!agentId) return;
    // 代号在**发起时**取：返回时已被换代（切 agent / 另一次恢复）说明这个会话
    // 已经没人要了，`bindSession` 会拒绝并收掉它。
    const token: SessionToken = { generation: generationRef.current, agentId };
    try {
      const sid = await openAgentChat({
        agentId,
        workspace,
        prompt: '',
        mode: 'auto',
        // 模型必须带上：ACP 在 `create()` 里会按 `ctx.model_id` 预切（`acp.rs`
        // “新会话是容易被忽略的一条路径”）。不带就等于白建一个会话，
        // 随后真实 `Turn` 还得再切一次，且中途 UI 显示与实际不一致。
        modelId,
      });
      bindSession(sid, token);
    } catch (err) {
      console.warn('[session-lifecycle] silent session open failed', err);
    }
  }, [agentId, workspace, modelId, bindSession]);

  useEffect(() => {
    // Ref 镜像集中同步（前端架构约定 3）：本 effect 是 agentId 的落点。
    agentRef.current = agentId;
    const key = agentId ?? '';

    // 外部恢复进行中：agent 的落定由恢复流程自己 bind。这里只把基线追上目标值，
    // 绝不 discard / 另开静默会话 —— 两个后端会话互相覆盖是恢复失败的主因。
    if (restoreTargetRef.current !== null) {
      if (key === restoreTargetRef.current) {
        restoreTargetRef.current = null;
        prevAgentRef.current = key;
      }
      return;
    }

    const prevKey = prevAgentRef.current;
    prevAgentRef.current = key;

    // 两种情况都要（重新）建会话：
    // 1. **首次落定 agent**（`prevKey === ''` → 有值）：tab 新建时 `agentId`
    //    往往是空的，用户在 chat 里第一次选 agent 就属于这种 —— 若只处理
    //    「切换」，这一次永远不会建会话，模型列表于是停留在我会话外那份。
    // 2. **切换 agent**：清掉旧会话，为新 agent 重开。
    //
    // 不处理的是「首次仍是空」（还没选 agent）与「值没变」（重复渲染）。
    // 首次落定且 tab data 已带会话 = 视图卸载后**重挂载**：那个会话还活着
    // （卸载不再 cancel），必须原样接回，既不能 cancel 也不能再开一个。
    const firstSettle = prevKey === '' && key !== '';
    const switched = prevKey !== '' && prevKey !== key;
    if (!firstSettle && !switched) return;
    if (firstSettle && sessionIdRef.current) return;

    // 换代：此前发出的 silent/open/resume 结果此后都不能写会话身份。
    generationRef.current += 1;
    discardSession();
    onAgentChanged?.();
    void openSilentSession();
    // openSilentSession / onAgentChanged / discardSession 由调用方保证稳定，不参与触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, tabKey, tabId]);

  return {
    sessionIdRef,
    openSilentSession,
    primeAgentBaseline,
    discardSession,
    prepareExternalSession,
    bindSession,
    abortExternalSession,
    isCurrent,
  };
}
