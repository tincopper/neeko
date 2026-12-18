import { useCallback, useEffect, useRef } from 'react';

import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { openAgentChat } from '../api/agentChatApi';

import {
  StaleSessionError,
  useSessionAcquisition,
  type SessionToken,
} from './useSessionAcquisition';

export type { SessionToken };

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
 * # 身份写入与获取的单飞 / 世代 CAS 在 `useSessionAcquisition`
 *
 * 预开是**预取**而不是第二个创建者：`ensureSession` 与挂载预开共享同一个在途
 * Promise；绑定只接受发起时的 token，迟到结果被拒并取消（防泄漏）。
 * 本 hook 只保留「何时换会话」（agent 变化 effect）、模型参数与恢复目标抑制。
 */
export interface AgentSessionLifecycle {
  /** 当前会话 id 的可变引用（事件过滤与续聊都用它）。 */
  sessionIdRef: React.MutableRefObject<string | undefined>;
  /** 单飞获取当前 tab 的会话（等待在途静默预开，或复用它）。 */
  ensureSession: () => Promise<string>;
  /** 当前世代 + agent 的 token（发送路径用于校验异步期间身份未被替换）。 */
  currentToken: () => SessionToken;
  /** 为新 agent 开一个静默会话（选 agent 时自动调用）。 */
  openSilentSession: () => Promise<void>;
  /** 丢弃当前会话（通知后端停掉 + 清本地身份）。恢复外部目标会话前也用。 */
  discardSession: () => void;
  /** 预置「当前 agent」基线，使紧接着的切换 effect **不要**清空会话。 */
  primeAgentBaseline: (agentId: string) => void;
  /** 开始一次外部会话接管（历史恢复）：换代 + 收掉旧会话。 */
  prepareExternalSession: (agentId: string) => SessionToken;
  /** 唯一的会话身份写入点（token 必需）。 */
  bindSession: (sid: string, token: SessionToken) => boolean;
  /** 放弃一次外部接管：代号仍是当前代号时清空绑定并收掉后端会话。 */
  abortExternalSession: (token: SessionToken) => void;
  /** 该 token 是否仍是当前代号。 */
  isCurrent: (token: SessionToken) => boolean;
}

export function useAgentSessionLifecycle(params: {
  agentId: string | undefined;
  /** 执行地址（tab 所属工作区单元）：静默会话的 cwd 由它决定。 */
  workspace: WorkspaceSession;
  tabKey: string;
  tabId: string;
  initialSessionId: string | undefined;
  /** 当前用户选择的模型 id（`undefined` = 未选，用 agent 默认）。 */
  modelId: string | undefined;
  /** agent 变化时一并清空的东西（如会话配置项）。 */
  onAgentChanged?: () => void;
  /** 把 `sid` 赋值前到达、被暂存的事件应用到 state。 */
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

  const acquisition = useSessionAcquisition({
    tabKey,
    tabId,
    initialSessionId,
    flushPendingEvents,
  });
  const {
    sessionIdRef,
    currentToken,
    isCurrent,
    setAgent,
    ensureSession: acquire,
    bindSession: commit,
    discardSession: clear,
    prepareExternalSession: prepare,
    abortExternalSession: abort,
  } = acquisition;

  /** 切换 effect 的「上一次 agent」基线。 */
  const prevAgentRef = useRef<string>('');
  /**
   * 有外部会话接管在执行中（值是**目标 agent**）。
   * 期间 agent 落定不得触发「discard + 静默开会话」—— 那会另起一个后端会话，
   * 与恢复出来的会话互相覆盖。
   */
  const restoreTargetRef = useRef<string | null>(null);

  const primeAgentBaseline = useCallback((next: string) => {
    prevAgentRef.current = next;
  }, []);

  const ensureSession = useCallback((): Promise<string> => {
    if (!agentId) return Promise.reject(new Error('agent not selected'));
    return acquire(() =>
      openAgentChat({
        agentId,
        workspace,
        prompt: '',
        mode: 'auto',
        // 模型必须带上：ACP 在 `create()` 里会按 `ctx.model_id` 预切。
        modelId,
      }),
    );
  }, [acquire, agentId, workspace, modelId]);

  const openSilentSession = useCallback(async () => {
    if (!agentId) return;
    try {
      await ensureSession();
    } catch (err) {
      // 过期结果已由 acquisition 取消（不是失败）；其余失败只记日志。
      if (err instanceof StaleSessionError) return;
      console.warn('[session-lifecycle] silent session open failed', err);
    }
  }, [agentId, ensureSession]);

  const discardSession = useCallback(() => {
    restoreTargetRef.current = null;
    clear();
  }, [clear]);

  const bindSession = useCallback(
    (sid: string, token: SessionToken) => {
      const accepted = commit(sid, token);
      if (accepted) restoreTargetRef.current = null;
      return accepted;
    },
    [commit],
  );

  const prepareExternalSession = useCallback(
    (targetAgentId: string): SessionToken => {
      primeAgentBaseline(targetAgentId);
      restoreTargetRef.current = targetAgentId;
      return prepare(targetAgentId);
    },
    [prepare, primeAgentBaseline],
  );

  const abortExternalSession = useCallback(
    (token: SessionToken) => {
      if (!isCurrent(token)) return;
      restoreTargetRef.current = null;
      abort(token);
    },
    [abort, isCurrent],
  );

  useEffect(() => {
    // Ref 镜像集中同步：本 effect 是 agentId 的落点。
    setAgent(agentId);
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
    const firstSettle = prevKey === '' && key !== '';
    const switched = prevKey !== '' && prevKey !== key;
    if (!firstSettle && !switched) return;
    // 首次落定且 tab data 已带会话 = 视图卸载后重挂载：会话还活着，保留。
    if (firstSettle && sessionIdRef.current) return;

    discardSession();
    onAgentChanged?.();
    void openSilentSession();
    // openSilentSession / onAgentChanged / discardSession 由调用方保证稳定，不参与触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, tabKey, tabId]);

  return {
    sessionIdRef,
    ensureSession,
    currentToken,
    openSilentSession,
    discardSession,
    primeAgentBaseline,
    prepareExternalSession,
    bindSession,
    abortExternalSession,
    isCurrent,
  };
}
