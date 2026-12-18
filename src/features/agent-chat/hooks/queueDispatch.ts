import type { AgentChatQueuedPrompt } from '@/shared/types/tab';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { cancelAgentStream, startAgentChat } from '../api/agentChatApi';

import { type SessionToken, StaleSessionError } from './useSessionAcquisition';

/**
 * 队列项的实际发送（从 `useQueueCoordinator.pump` 抽出的异步事务）。
 *
 * # 为什么发送要先 `ensureSession`
 *
 * 会话 id 未落定时若直接以 `sessionId=None` 调 `agent_stream`，后端会另开一条
 * 会话 —— 与在途静默预开形成两条后端会话，后返回者覆盖 tab 绑定（2026-12-18
 * 真机：真实会话在后台跑、事件被过滤、streaming 被清、队列永挂）。所以发送的
 * 唯一形状是：等待单飞会话获取 → 带该 `sessionId` 续聊。
 *
 * 成功不在此处改任何身份：`ensureSession` 已提交绑定；`busyRef` 保持到
 * `onTurnSettled` 结算。失败统一走 [`failDispatch`]（标失败项 + 暂停队列 +
 * 系统消息 + 清 busy/streaming）。
 */
export interface QueueDispatchEnv {
  item: AgentChatQueuedPrompt;
  workspace: WorkspaceSession;
  ensureSession: () => Promise<string>;
  currentToken: () => SessionToken;
  isCurrent: (token: SessionToken) => boolean;
  discardSession: () => void;
  sessionIdRef: React.MutableRefObject<string | undefined>;
  busyRef: React.MutableRefObject<boolean>;
  streamingRef: React.MutableRefObject<boolean>;
  setStreaming: (value: boolean) => void;
  fail: (item: AgentChatQueuedPrompt, reason: string) => void;
  pauseAll: () => void;
  appendSystemMessage: (text: string) => void;
}

function failDispatch(env: QueueDispatchEnv, err: unknown): void {
  env.busyRef.current = false;
  env.streamingRef.current = false;
  env.setStreaming(false);
  if (err instanceof StaleSessionError) {
    env.fail(env.item, '会话身份已被替换，本条未提交');
    env.pauseAll();
    env.appendSystemMessage('⚠ 启动会话失败: 会话身份已被替换');
    return;
  }
  const message = String(err);
  // 后端对失效 session 的续写返回 Conflict：不能继续持有这个死 id。
  if (message.includes('Conflict')) env.discardSession();
  env.fail(env.item, message);
  env.pauseAll();
  env.appendSystemMessage(`⚠ 启动会话失败: ${message}`);
}

export function dispatchQueuedPrompt(env: QueueDispatchEnv): void {
  void (async () => {
    let sid: string;
    let token: SessionToken;
    try {
      sid = await env.ensureSession();
      token = env.currentToken();
    } catch (err) {
      failDispatch(env, err);
      return;
    }

    try {
      const returned = await startAgentChat({
        agentId: env.item.agentId,
        workspace: env.workspace,
        prompt: env.item.text,
        files: env.item.files,
        skills: env.item.skills,
        mode: 'auto',
        sessionId: sid,
        modelId: env.item.modelId,
      });
      if (!env.isCurrent(token) || env.sessionIdRef.current !== sid) {
        if (returned !== sid) void cancelAgentStream(returned).catch(() => undefined);
        failDispatch(env, new StaleSessionError());
        return;
      }
      if (returned !== sid) {
        // 续聊契约必须回同一 sid；不同即后端开了额外会话，收掉它并报错。
        void cancelAgentStream(returned).catch(() => undefined);
        failDispatch(env, new Error(`会话身份不一致: 期望 ${sid}，收到 ${returned}`));
      }
    } catch (err) {
      failDispatch(env, err);
    }
  })();
}
