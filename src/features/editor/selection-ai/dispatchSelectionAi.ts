import { deliverChatPrompt, mintPendingPrompt } from '@/features/agent-chat/api/deliverChatPrompt';
import { openAgentChatTab } from '@/features/agent-chat/api/openChatTab';
import { agentCliTabs, insertToTerminalTarget } from '@/features/terminal';
import type { EditorAction } from '@/shared/utils/agentPrompt';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { launchAgentTerminalWithPrompt } from './agentTerminalLaunch';
import type { AiDispatchTarget } from './dispatchTarget';

/** 快捷动作：Explain / Review / Fix（Ask 走输入框）。唯一类型定义。 */
export type SelectionAiQuickAction = Exclude<EditorAction, 'ask'>;

/**
 * 按目标派发选中 AI 消息 —— 四种目标各走自己的端口（穷举 switch，新增 kind 由
 * 编译器强制处理）。成败**显式返回**：失败时面板保留并显示内联错误，不静默。
 */
export interface DispatchSelectionAiOptions {
  /** Chat 类目标：自动发送开关。默认 true。CLI 目标恒提交（不适用）。 */
  autoSend?: boolean;
}

export interface DispatchSelectionAiResult {
  ok: boolean;
  error?: string;
}

export async function dispatchSelectionAi(
  session: WorkspaceSession,
  target: AiDispatchTarget,
  message: string,
  opts: DispatchSelectionAiOptions = {},
): Promise<DispatchSelectionAiResult> {
  switch (target.kind) {
    case 'cli-terminal': {
      // 「候选是谁」与「是否前台」都只由 terminal 域仲裁给出（`agentCliTabs`），
      // 这里不复制谓词、不重算 isFallback —— 那会是同一判据的第二份实现。
      const targetTab = agentCliTabs(session).find((entry) => entry.tab.id === target.tabId);
      if (!targetTab) {
        return { ok: false, error: '目标终端已关闭' };
      }
      // `submit: true` 才是「写入并提交」：bracketed paste 里的 `\r` 不会触发提交。
      const inserted = insertToTerminalTarget(session, targetTab, message, { submit: true });
      return inserted.ok ? { ok: true } : { ok: false, error: '终端尚未就绪，无法写入' };
    }

    case 'chat-tab': {
      const ok = deliverChatPrompt(session, target.tabId, {
        text: message,
        autoSend: opts.autoSend ?? true,
      });
      return ok ? { ok: true } : { ok: false, error: '目标 Chat 已关闭' };
    }

    case 'new-chat': {
      // 模型属于 agent：未指定 agent（走默认）时不能把「另一个 agent 的模型 id」写进
      // tab data —— `useSelectedModelSync` 会把它当成目标模型，却对着默认 agent 解析。
      const modelId = target.agentId ? (target.modelId ?? undefined) : undefined;
      openAgentChatTab(session, {
        agentId: target.agentId || undefined,
        data: {
          modelId,
          // nonce 铸造与「投给已有 tab」共用同一实现（一次性投递身份唯一）。
          pendingPrompt: mintPendingPrompt({ text: message, autoSend: opts.autoSend ?? true }),
        },
      });
      return { ok: true };
    }

    case 'new-cli': {
      return launchAgentTerminalWithPrompt({
        projectId: session.projectId,
        agentId: target.agentId,
        message,
      });
    }
  }
}
