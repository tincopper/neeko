import { invoke } from '@tauri-apps/api/core';

import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 无会话注释/文档翻译后端命令的 API 门面（AGENTS.md：前端不直接 import invoke）。
 *
 * 与 `src-tauri/src/agent/chat/translation/` 对应：一次性执行（完整文本返回），
 * 取消按前端生成的 runId 精确路由（幂等）。
 */

/** `translation_run_once` 请求体（驼峰命名，serde 映射后端 snake_case）。 */
export interface TranslationRunRequest {
  agentId: string;
  projectId: ProjectId;
  /** 前端管线组装好的完整翻译 prompt */
  prompt: string;
  /** 用户选择的模型 ID；缺省走 agent 默认 */
  modelId?: string;
}

/** 运行一次无会话翻译 turn，返回最终完整文本。 */
export function runTranslationOnce(req: TranslationRunRequest, runId: string): Promise<string> {
  return invoke<string>('translation_run_once', { req, runId });
}

/** 取消在途翻译 run（幂等；未知 runId 后端也返回成功）。 */
export function cancelTranslationRun(runId: string): Promise<void> {
  return invoke<void>('translation_cancel', { runId });
}
