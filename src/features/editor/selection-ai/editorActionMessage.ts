import type { EditorAction } from '@/shared/utils/agentPrompt';
import { buildCodeMessage } from '@/shared/utils/agentPrompt';
import { relativeToRoot } from '@/shared/utils/fileRef';

/**
 * 代码动作消息构造的**唯一实现**：选区工具栏（Ask / Explain / Review / Fix）与
 * 诊断 AI 动作共用。
 *
 * 发给 agent 的路径保持项目相对（可读性）；`filePath` 已 canonical 绝对，
 * 剥根转换仅用于消息文本。
 */
export function buildEditorActionMessage(
  action: EditorAction,
  range: { startLine: number; endLine: number },
  ctx: { filePath: string; projectPath: string | null },
  diagnostic?: string,
  question?: string,
): string {
  return buildCodeMessage(
    action,
    {
      filePath: relativeToRoot(ctx.projectPath ?? '', ctx.filePath),
      startLine: range.startLine,
      endLine: range.endLine,
      diagnostic,
    },
    question,
  );
}
