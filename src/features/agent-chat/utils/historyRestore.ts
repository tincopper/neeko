import type { ModelInfo } from '@/features/agent/api/agentApi';
import {
  getConversationMessages,
  scanConversations,
} from '@/features/conversation/api/conversationApi';
import type { ConversationMessage } from '@/features/conversation/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 把历史会话记录的 model 字符串匹配回 `ModelInfo`。
 *
 * OpenCode 历史新格式保存 `providerID/modelID`，Pi / 旧记录可能只保存 model id。
 * 先按不透明完整 id 精确匹配；provider/model 与模型列表的 `group + id` 形状互转；
 * 旧裸 id 只有在唯一候选时才回落，避免同名 provider 下静默挑错。
 * 无匹配或有歧义返回 `undefined`，调用方再回落到当前可用模型。
 */
function uniqueModel(models: ModelInfo[]): ModelInfo | undefined {
  return models.length === 1 ? models[0] : undefined;
}

/** 拆 `provider/model`；无分隔符或分隔符在首尾时返回 `null`。 */
function splitProviderModel(value: string): { providerId: string; modelId: string } | null {
  const separator = value.indexOf('/');
  if (separator <= 0 || separator === value.length - 1) return null;
  return { providerId: value.slice(0, separator), modelId: value.slice(separator + 1) };
}

/** 模型 id 的最后一段（`provider/model` → `model`；无分隔符则原样返回）。 */
function bareModelIdOf(modelId: string): string {
  const separator = modelId.lastIndexOf('/');
  return separator >= 0 ? modelId.slice(separator + 1) : modelId;
}

export function matchModel(
  models: ModelInfo[],
  historyModel: string | null | undefined,
): ModelInfo | undefined {
  if (!historyModel) return undefined;

  // 1) 不透明完整 id 精确命中（可能同时命中多条 → 歧义，不猜）。
  const exact = uniqueModel(models.filter((model) => model.id === historyModel));
  if (exact) return exact;

  // 2) `provider/model` 与模型目录的 `group + id` 形状互转。
  const parts = splitProviderModel(historyModel);
  if (parts) {
    const byGroup = uniqueModel(
      models.filter((model) => model.id === parts.modelId && model.group === parts.providerId),
    );
    if (byGroup) return byGroup;
  }

  // 3) 旧记录只有裸 model id（也兼容目录仍用 `provider/model` 复合 id）：必须唯一命中。
  return uniqueModel(models.filter((model) => bareModelIdOf(model.id) === historyModel));
}

/**
 * 恢复会话时的目标模型：历史模型能唯一匹配就用它，否则回落当前模型目录的首项；
 * 目录为空时返回 `undefined`（交由 agent 原生默认模型接管）。
 */
export function resolveRestoreModel(
  models: ModelInfo[],
  historyModel: string | null | undefined,
): ModelInfo | undefined {
  return (historyModel ? matchModel(models, historyModel) : undefined) ?? models[0];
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
