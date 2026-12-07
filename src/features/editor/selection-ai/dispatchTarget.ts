import { categorizeSessionTabs, foregroundAgentCliTab } from '@/features/terminal';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

/**
 * 编辑器选中 AI 的**派发目标**（策略集已知且固定 → discriminated union + 穷举 switch）。
 *
 * 为什么是 union 而不是字符串 + 可选字段：四种目标的行为彻底不同（写终端 / 写 Chat
 * data / 新建 Chat / 新建终端），`switch` 穷举让新增一种目标在编译期被强制处理。
 */
export type AiDispatchTarget =
  /** 已打开的 Agent CLI 终端（terminal kind + `agentId !== null`）。 */
  | { kind: 'cli-terminal'; tabId: string }
  /** 已打开的 Agent Chat tab。 */
  | { kind: 'chat-tab'; tabId: string }
  /** 新建 Agent Chat（可选 Agent 与模型）。 */
  | { kind: 'new-chat'; agentId: string; modelId: string | null }
  /** 保留现有「打开 Agent 终端」能力（模型不可选）。 */
  | { kind: 'new-cli'; agentId: string };

/**
 * 按项目持久化的偏好（设计 §2 / §5）。
 *
 * `target` 的 `tabId` 可能已失效 —— 解析期由 [`resolveDefaultTarget`] 回落，
 * 持久化层不做存在性校验（那会是第二份「活着的 tab」真相）。
 */
export interface SelectionAiPref {
  /** 上次所选目标。 */
  target: AiDispatchTarget;
  /** 「新建 Chat」的上次 Agent / 模型。 */
  newChat: { agentId: string; modelId: string | null };
  /** Chat 类目标是否自动发送。默认 true。 */
  autoSend: boolean;
}

/**
 * 候选枚举：**本 workspace** 的全部 Agent CLI 终端 + 全部 Agent Chat tab（按 tab 栏
 * 视觉序，`selectOrderedTabs` 是唯一顺序口径），末尾追加两个「新建」项。
 *
 * 为什么新建项固定排末尾：它们不是「已打开的东西」，混进视觉序里会让人以为
 * 它们也是某条 tab。R5 的「顺序遵循现有 tab 视觉序」只约束已打开的候选。
 *
 * @param pref 用于填充「新建 Chat / 新建终端」的默认 Agent 与模型（偏好里的上次值）。
 */
export function listDispatchTargets(
  session: WorkspaceSession,
  pref: SelectionAiPref,
): AiDispatchTarget[] {
  // 一次快照给出「全序 + 两类候选」（判据与顺序都归 terminal 域）；
  // 本函数只负责把类别映射成派发目标 —— 不复制谓词、不再读第二遍 store。
  const { ordered, agentCli, agentChat } = categorizeSessionTabs(session);
  const kindById = new Map<string, 'cli-terminal' | 'chat-tab'>();
  for (const { tab } of agentCli) kindById.set(tab.id, 'cli-terminal');
  for (const { tab } of agentChat) kindById.set(tab.id, 'chat-tab');

  const openTargets = ordered.flatMap(({ tab }): AiDispatchTarget[] => {
    const kind = kindById.get(tab.id);
    if (kind === 'cli-terminal') return [{ kind, tabId: tab.id }];
    if (kind === 'chat-tab') return [{ kind, tabId: tab.id }];
    return [];
  });

  return [
    ...openTargets,
    {
      kind: 'new-chat',
      agentId: pref.newChat.agentId,
      modelId: pref.newChat.modelId,
    },
    { kind: 'new-cli', agentId: pref.newChat.agentId },
  ];
}

/** 上次目标是否仍存在于候选里（tab 类按 id；新建类按 kind）。 */
function matchExistingTarget(
  candidates: readonly AiDispatchTarget[],
  target: AiDispatchTarget,
): AiDispatchTarget | null {
  switch (target.kind) {
    case 'cli-terminal':
    case 'chat-tab':
      return candidates.find((c) => c.kind === target.kind && c.tabId === target.tabId) ?? null;
    case 'new-chat': {
      const found = candidates.find(
        (c): c is Extract<AiDispatchTarget, { kind: 'new-chat' }> => c.kind === 'new-chat',
      );
      if (!found) return null;
      // 上次目标的 Agent/模型优先于候选的默认值（用户上次的选择）。
      return {
        kind: 'new-chat',
        agentId: target.agentId || found.agentId,
        modelId: target.modelId ?? found.modelId,
      };
    }
    case 'new-cli': {
      const found = candidates.find(
        (c): c is Extract<AiDispatchTarget, { kind: 'new-cli' }> => c.kind === 'new-cli',
      );
      if (!found) return null;
      return { kind: 'new-cli', agentId: target.agentId || found.agentId };
    }
  }
}

/**
 * 默认目标（PRD D4 三档回落）：
 *
 * 1. 上次目标仍存在 → 用它；
 * 2. 否则**前台** Agent CLI 终端（`foregroundAgentCliTab`，不是视觉序首个）；
 * 3. 否则新建 Chat（沿用偏好里的 Agent / 模型）。
 *
 * 候选为空也必须给出确定结果（最终兜底直接由偏好造一个 new-chat），
 * 让 UI 永远有可发送的目标。
 */
export function resolveDefaultTarget(
  session: WorkspaceSession,
  pref: SelectionAiPref,
  candidates: readonly AiDispatchTarget[],
): AiDispatchTarget {
  const previous = matchExistingTarget(candidates, pref.target);
  if (previous) return previous;

  const foreground = foregroundAgentCliTab(session);
  if (foreground) {
    const candidate = candidates.find(
      (c) => c.kind === 'cli-terminal' && c.tabId === foreground.tab.id,
    );
    if (candidate) return candidate;
  }

  const newChat = candidates.find(
    (c): c is Extract<AiDispatchTarget, { kind: 'new-chat' }> => c.kind === 'new-chat',
  );
  if (newChat) return newChat;

  return { kind: 'new-chat', agentId: pref.newChat.agentId, modelId: pref.newChat.modelId };
}
