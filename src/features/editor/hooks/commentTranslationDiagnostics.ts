/**
 * 注释翻译失败诊断报告：构造 / 格式化 / 控制台日志（单一副作用点）。
 *
 * 与 `commentTranslationFailures.ts` 分工：后者决定「哪类失败打扰用户（通知中心）」，
 * 本模块负责「可供排查与复制的结构化诊断」与「失败时才输出的控制台日志」。
 */
import type { CommentFailureDetail } from '../comment/failureDetails';
import { COMMENT_TRANSLATION_PROFILE } from '../comment/translationCache';

export interface CommentTranslationDiagnosticReport {
  /** ISO 时间戳。 */
  timestamp: string;
  filePath: string;
  targetLanguage: string;
  agentId: string;
  modelId: string | null;
  profile: string;
  failures: CommentFailureDetail[];
}

export interface BuildDiagnosticReportInput {
  filePath: string;
  targetLanguage: string;
  agentId: string;
  modelId?: string | null;
  failures: readonly CommentFailureDetail[];
  /** 可注入时间，便于测试确定性。 */
  now?: Date;
}

export function buildDiagnosticReport(
  input: BuildDiagnosticReportInput,
): CommentTranslationDiagnosticReport {
  const now = input.now ?? new Date();
  return {
    timestamp: now.toISOString(),
    filePath: input.filePath,
    targetLanguage: input.targetLanguage,
    agentId: input.agentId,
    modelId: input.modelId ?? null,
    profile: COMMENT_TRANSLATION_PROFILE,
    failures: input.failures.map((failure) => ({ ...failure })),
  };
}

/** 结构化、可复制的诊断文本（JSON pretty）。 */
export function formatDiagnosticReport(report: CommentTranslationDiagnosticReport): string {
  return JSON.stringify(report, null, 2);
}

/** 只有存在失败时才向控制台输出诊断，避免正常翻译刷屏。 */
export function logDiagnosticReport(report: CommentTranslationDiagnosticReport): void {
  if (report.failures.length === 0) return;
  console.error('[CommentTranslation] 翻译失败诊断', report);
}
