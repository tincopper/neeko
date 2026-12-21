import { useCallback } from 'react';

import { useEditorStore } from '@/shared/store/editorStore';
import type { AgentChatQueuedPrompt, AgentChatTabData } from '@/shared/types/tab';

/**
 * per-tab prompt 队列的**唯一读写面**。
 *
 * # 为什么状态在 tab data，而不是 hook 内的 `useState`
 *
 * `AgentChatTabView` 只在激活 tab 时挂载：切 tab 就卸载。队列若是 hook 里的
 * `useState`，切走一次就静默清空 —— 而用户排队的东西恰恰是「我一会儿还要发」的。
 * 因此队列住在 `AgentChatTabData.queuedPrompts`：切 tab / 重挂载仍可见，关 tab
 * 由 tab 生命周期一并带走，应用重启不重放（见该字段的 docstring）。
 *
 * # 为什么动作都是「读 store → 改 → 写回」
 *
 * `beginNext` 必须**同步**取走并移除：若用调用方传进来的 `items` 副本做判断，
 * 两个回调在同一帧里各取一次，就会把同一条 prompt 发送两次。store 快照是
 * 唯一能给出「当前还剩什么」的地方。
 *
 * # 为什么没有 `sending` 状态
 *
 * 「正在发」只属于当前 coordinator 的 in-flight 引用：它不是队列事实，写进
 * tab data 会在崩溃 / 重挂载后留下一条永远不会被消费的僵尸项。发送失败会
 * 以 `failed` 插回队首（可见、可删、可重试）。
 */
export interface CommandQueue {
  /** 当前队列（渲染值，来源是 tab data）。 */
  items: AgentChatQueuedPrompt[];
  /** 追加一条提交快照。`options` 只给「能力不支持」这类**立即失败**的可见副本用。 */
  enqueue: (
    item: Omit<AgentChatQueuedPrompt, 'id' | 'status'>,
    options?: { status?: AgentChatQueuedPrompt['status']; error?: string },
  ) => void;
  /** 原子取走第一条 `queued` 并移除；没有可发项时返回 `null`。 */
  beginNext: () => AgentChatQueuedPrompt | null;
  /** 发送失败：插回队首并标记 `failed` + 原因。 */
  fail: (item: AgentChatQueuedPrompt, error: string) => void;
  /** `queued` → `paused`（`failed` 原样保留），停止自动消费。 */
  pauseAll: () => void;
  /** `paused` → `queued`（`failed` 原样保留），恢复自动消费。 */
  resume: () => void;
  /** 失败项重试：保留原 prompt/files/skills，但使用当前选择的模型。 */
  retryFailed: (id: string, modelId: string | undefined) => boolean;
  remove: (id: string) => void;
  clear: () => void;
}

/** 读取某个 tab 的队列（**唯一读取点**，含 `undefined` 字段的旧 tab 兼容）。 */
export function readQueuedPrompts(tabKey: string, tabId: string): AgentChatQueuedPrompt[] {
  const tab = useEditorStore.getState().tabs[tabKey]?.tabs.find((t) => t.id === tabId);
  if (tab?.data.kind !== 'agent-chat') return [];
  return tab.data.queuedPrompts ?? [];
}

/** 写回队列。空队列写 `undefined`（显式清除），不留空数组这种第二表示。 */
function writeQueuedPrompts(tabKey: string, tabId: string, next: AgentChatQueuedPrompt[]): void {
  const partial: Partial<AgentChatTabData> = {
    queuedPrompts: next.length > 0 ? next : undefined,
  };
  useEditorStore.getState().updateTab(tabKey, tabId, partial);
}

/** 生成队列项身份（`crypto.randomUUID` 在目标运行环境恒可用）。 */
function newQueueId(): string {
  return crypto.randomUUID();
}

export function useCommandQueue(params: {
  tabKey: string;
  tabId: string;
  /** 渲染值：调用方从 tab data 读到的队列（`AgentChatTabData.queuedPrompts`）。 */
  items: AgentChatQueuedPrompt[];
}): CommandQueue {
  const { tabKey, tabId, items } = params;

  const enqueue = useCallback<CommandQueue['enqueue']>(
    (item, options) => {
      const next: AgentChatQueuedPrompt = {
        ...item,
        id: newQueueId(),
        status: options?.status ?? 'queued',
        ...(options?.error ? { error: options.error } : {}),
      };
      writeQueuedPrompts(tabKey, tabId, [...readQueuedPrompts(tabKey, tabId), next]);
    },
    [tabKey, tabId],
  );

  const beginNext = useCallback(() => {
    const queue = readQueuedPrompts(tabKey, tabId);
    const index = queue.findIndex((item) => item.status === 'queued');
    if (index < 0) return null;
    const next = queue[index];
    writeQueuedPrompts(tabKey, tabId, [...queue.slice(0, index), ...queue.slice(index + 1)]);
    return next;
  }, [tabKey, tabId]);

  const fail = useCallback(
    (item: AgentChatQueuedPrompt, error: string) => {
      // 先滤掉同 id（防「已在队首又被插一次」的重复），再插回队首：
      // 失败项必须留在最显眼的位置，而不是被后来的 `queued` 项埋掉。
      const rest = readQueuedPrompts(tabKey, tabId).filter((it) => it.id !== item.id);
      writeQueuedPrompts(tabKey, tabId, [{ ...item, status: 'failed', error }, ...rest]);
    },
    [tabKey, tabId],
  );

  const pauseAll = useCallback(() => {
    const queue = readQueuedPrompts(tabKey, tabId);
    if (!queue.some((item) => item.status === 'queued')) return;
    writeQueuedPrompts(
      tabKey,
      tabId,
      queue.map((item) => (item.status === 'queued' ? { ...item, status: 'paused' } : item)),
    );
  }, [tabKey, tabId]);

  const resume = useCallback(() => {
    const queue = readQueuedPrompts(tabKey, tabId);
    if (!queue.some((item) => item.status === 'paused')) return;
    writeQueuedPrompts(
      tabKey,
      tabId,
      queue.map((item) =>
        item.status === 'paused' ? { ...item, status: 'queued', error: undefined } : item,
      ),
    );
  }, [tabKey, tabId]);

  const retryFailed = useCallback(
    (id: string, modelId: string | undefined) => {
      const queue = readQueuedPrompts(tabKey, tabId);
      const item = queue.find((queued) => queued.id === id && queued.status === 'failed');
      if (!item) return false;
      writeQueuedPrompts(
        tabKey,
        tabId,
        queue.map((queued) =>
          queued.id === id ? { ...queued, status: 'queued', error: undefined, modelId } : queued,
        ),
      );
      return true;
    },
    [tabKey, tabId],
  );

  const remove = useCallback(
    (id: string) => {
      writeQueuedPrompts(
        tabKey,
        tabId,
        readQueuedPrompts(tabKey, tabId).filter((item) => item.id !== id),
      );
    },
    [tabKey, tabId],
  );

  const clear = useCallback(() => {
    writeQueuedPrompts(tabKey, tabId, []);
  }, [tabKey, tabId]);

  return { items, enqueue, beginNext, fail, pauseAll, resume, retryFailed, remove, clear };
}
