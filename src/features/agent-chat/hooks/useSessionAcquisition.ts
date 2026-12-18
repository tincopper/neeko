import { useCallback, useRef } from 'react';

import { useEditorStore } from '@/shared/store/editorStore';

import { cancelAgentStream } from '../api/agentChatApi';

/**
 * 会话身份的所有权与**单飞获取 + 世代 CAS 提交**（`useAgentSessionLifecycle` 的底座）。
 *
 * # 为什么单独一个 owner
 *
 * 一个 chat tab 的会话身份是**后端资源**：同一时刻只应有一条会话、一个创建者。
 * 历史上静默预开（`agent_chat_open`）与首条发送（`agent_stream`）各自异步创建，
 * 后写者胜覆盖了已绑定 sid —— 真实会话在后台跑、事件按 sid 被过滤、live 快照
 * 又把 streaming 清掉（2026-12-18 真机）。这里把「取会话 / 绑会话 / 作废」收成
 * 唯一所有者：预取与首次使用共享同一在途 Promise（单飞），任何异步结果只能凭
 * 发起时的 [`SessionToken`] 提交；世代或目标 agent 不匹配即拒绝并回收后端会话。
 *
 * 不变量：
 * 1. `sessionIdRef` 只在 [`bindSession`] / [`discardSession`] 两个同步转移里写；
 * 2. 每次成功绑定、作废或外部接管都推进世代，使所有在途旧 token 失效；
 * 3. 同一世代最多一个在途获取（`inflightRef`），重复调用复用同一 Promise。
 */
export interface SessionToken {
  /** 操作代号：只有等于当前世代的结果可提交会话身份。 */
  generation: number;
  /** 该次操作的目标 agent；agent 已切换则提交被拒。 */
  agentId: string;
}

/** `open` 的结果在提交时已过期（期间切 agent / 丢弃 / 恢复接管）。 */
export class StaleSessionError extends Error {
  constructor() {
    super('会话身份已被替换');
    this.name = 'StaleSessionError';
  }
}

export interface SessionAcquisition {
  /** 当前会话 id 的可变引用（事件过滤与续聊都用它）。 */
  sessionIdRef: React.MutableRefObject<string | undefined>;
  /** 当前世代 + 当前 agent 的 token（发送路径在 `ensureSession` 之后捕获）。 */
  currentToken: () => SessionToken;
  isCurrent: (token: SessionToken) => boolean;
  /** 同步目标 agent 基线（agent 落定 / 切换 / 外部接管时调用）。 */
  setAgent: (agentId: string | undefined) => void;
  /**
   * 单飞获取：已绑定 → 当前 sid；同世代在途 → 同一 Promise；否则由 `open` 创建并提交。
   * 提交被拒（token 过期）时抛 [`StaleSessionError`]，后端 sid 已被取消。
   */
  ensureSession: (open: (token: SessionToken) => Promise<string>) => Promise<string>;
  /** 唯一身份写入点：token 无效则取消 `sid` 并返回 false；成功则推进世代并提交。 */
  bindSession: (sid: string, token: SessionToken) => boolean;
  /** 彻底作废：推进世代 + 清 ref/tab + 取消当前会话（在途结果随之失效）。 */
  discardSession: () => void;
  /** 外部接管（恢复）：换代 + 收掉旧会话 + 设目标 agent，返回本次 token。 */
  prepareExternalSession: (agentId: string) => SessionToken;
  /** 放弃本次外部接管；token 仍是当前世代时作废当前会话。 */
  abortExternalSession: (token: SessionToken) => void;
}

export function useSessionAcquisition(params: {
  tabKey: string;
  tabId: string;
  initialSessionId: string | undefined;
  /** 把 `sid` 赋值前到达暂存的事件一次性应用（消费逻辑由调用方注入）。 */
  flushPendingEvents?: (sid: string) => void;
}): SessionAcquisition {
  const { tabKey, tabId, initialSessionId, flushPendingEvents } = params;
  const sessionIdRef = useRef<string | undefined>(initialSessionId);
  const generationRef = useRef(0);
  const agentRef = useRef<string | undefined>(undefined);
  const inflightRef = useRef<{ token: SessionToken; promise: Promise<string> } | null>(null);

  const cancelSession = useCallback((sid: string) => {
    void cancelAgentStream(sid).catch(() => undefined);
  }, []);

  /** 只清当前会话（不推进世代），供 `discardSession` / `prepareExternalSession` 复用。 */
  const clearCurrent = useCallback(() => {
    const stale = sessionIdRef.current;
    sessionIdRef.current = undefined;
    useEditorStore.getState().updateTab(tabKey, tabId, { sessionId: undefined });
    if (stale) cancelSession(stale);
  }, [tabKey, tabId, cancelSession]);

  const setAgent = useCallback((agentId: string | undefined) => {
    agentRef.current = agentId;
  }, []);

  const currentToken = useCallback(
    (): SessionToken => ({ generation: generationRef.current, agentId: agentRef.current ?? '' }),
    [],
  );

  const isCurrent = useCallback(
    (token: SessionToken) => token.generation === generationRef.current,
    [],
  );

  const bindSession = useCallback(
    (sid: string, token: SessionToken): boolean => {
      if (!isCurrent(token) || token.agentId !== (agentRef.current ?? '')) {
        cancelSession(sid);
        return false;
      }
      // 成功提交即换代：同一世代的其它在途获取/恢复结果此后一律过期。
      generationRef.current += 1;
      inflightRef.current = null;
      sessionIdRef.current = sid;
      useEditorStore.getState().updateTab(tabKey, tabId, { sessionId: sid });
      flushPendingEvents?.(sid);
      return true;
    },
    [isCurrent, cancelSession, tabKey, tabId, flushPendingEvents],
  );

  const discardSession = useCallback(() => {
    generationRef.current += 1;
    inflightRef.current = null;
    clearCurrent();
  }, [clearCurrent]);

  const ensureSession = useCallback(
    (open: (token: SessionToken) => Promise<string>): Promise<string> => {
      const bound = sessionIdRef.current;
      if (bound) return Promise.resolve(bound);
      const existing = inflightRef.current;
      if (existing && isCurrent(existing.token)) return existing.promise;
      const token: SessionToken = {
        generation: generationRef.current,
        agentId: agentRef.current ?? '',
      };
      const promise = open(token)
        .then((sid) => {
          if (!bindSession(sid, token)) throw new StaleSessionError();
          return sid;
        })
        .finally(() => {
          if (inflightRef.current?.promise === promise) inflightRef.current = null;
        });
      inflightRef.current = { token, promise };
      return promise;
    },
    [bindSession, isCurrent],
  );

  const prepareExternalSession = useCallback(
    (targetAgentId: string): SessionToken => {
      generationRef.current += 1;
      inflightRef.current = null;
      clearCurrent();
      agentRef.current = targetAgentId;
      return { generation: generationRef.current, agentId: targetAgentId };
    },
    [clearCurrent],
  );

  const abortExternalSession = useCallback(
    (token: SessionToken) => {
      if (!isCurrent(token)) return;
      discardSession();
    },
    [isCurrent, discardSession],
  );

  return {
    sessionIdRef,
    currentToken,
    isCurrent,
    setAgent,
    ensureSession,
    bindSession,
    discardSession,
    prepareExternalSession,
    abortExternalSession,
  };
}
