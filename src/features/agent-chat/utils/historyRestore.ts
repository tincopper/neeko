import type { ModelInfo } from '@/features/agent/api/agentApi';
import {
  getConversationMessages,
  scanConversations,
} from '@/features/conversation/api/conversationApi';
import type { ConversationMessage } from '@/features/conversation/types';
import { resolveModelById } from '@/shared/utils/modelTarget';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 把历史会话记录的 model 字符串匹配回 `ModelInfo`。
 *
 * 历史记录里可能是 `providerID/modelID` 复合串，也可能就是模型 id。`ModelInfo.id`
 * 的语义是**不透明**的（opencode 的复合串本身就带 provider 前缀，Claude 可能是
 * `default` 别名），因此这里不做 provider 拆解匹配 —— 按整串全等，再退化到单段 id。
 * 无匹配返回 `undefined`（回落 agent 默认模型）。
 *
 * 重名歧义（同一裸 id 出现在多个 provider 下）交给 `resolveModelById` ——
 * 历史记录同样只有裸 id，无法分辨 group，那是协议层的上限。
 */
export function matchModel(
  models: ModelInfo[],
  historyModel: string | null | undefined,
): ModelInfo | undefined {
  if (!historyModel) return undefined;
  const [, ...rest] = historyModel.split('/');
  const bareId = rest.join('/') || historyModel;
  return resolveModelById(models, historyModel) ?? resolveModelById(models, bareId);
}

/**
 * 读取一条历史会话的完整正文（分页由 API wrapper 内部完成）。
 *
 * # 为什么读失败要先补扫一次
 *
 * 前端有两个恢复入口：History 列表（列出来之前已按项目扫描过）与**侧栏会话行**
 * （可能来自从未打开过 History 的项目）。后者点进来时对话索引里可能没有这条 id，
 * 后端 `getConversationMessages` 会报 "Conversation not found in cache" ——
 * 直接把它当成失败会让「点回来」永远只得到 Retry 横幅。
 *
 * 补扫按 `(agentId, projectId)` 收窄（不是全量），成功后会把会话写进内存缓存与磁盘索引，
 * History 面板随后也能看到它。第二次仍失败时抛**第一次**的错误（更接近根因）。
 */
export async function loadConversationHistory(
  conversationId: string,
  agentId: string,
  projectId: ProjectId,
): Promise<ConversationMessage[]> {
  try {
    return await getConversationMessages(conversationId);
  } catch (firstError) {
    try {
      await scanConversations(agentId, projectId);
    } catch {
      // 扫描失败不掩盖原错误：下面还会重试一次读取。
    }
    try {
      return await getConversationMessages(conversationId);
    } catch {
      throw firstError;
    }
  }
}
