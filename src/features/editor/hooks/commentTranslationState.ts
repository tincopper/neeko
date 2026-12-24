/**
 * 注释翻译状态机的纯状态迁移（无 React 依赖，可独立测试）。
 *
 * 状态结构只在这里定义；`useCommentTranslationRunner` 只负责生命周期与调用顺序。
 */
import type { CommentDisplayMode, CommentTranslationEntry } from '../comment/commentTranslations';
import type { Progress } from '../comment/translateSegments';
import type { CommentTranslationResult } from '../comment/useCommentTranslation';

import type { CommentTranslationDiagnosticReport } from './commentTranslationDiagnostics';

export interface CommentTranslateState {
  running: boolean;
  mode: CommentDisplayMode;
  total: number;
  done: number;
  codeSegments: number;
  skippedGroups: number;
  failed: number;
  cacheHits: number;
  /**
   * 最近一次**非 cacheOnly** 运行的诊断报告（含逐条失败定位）。
   *
   * 失败列表只在 `failureReport.failures` 里存一份 —— 曾经另有 `state.failures`
   * 与它同值，属于同一事实的第二份副本，已在整理中删除。
   */
  failureReport: CommentTranslationDiagnosticReport | null;
}

const EMPTY_COUNTS = {
  total: 0,
  done: 0,
  codeSegments: 0,
  skippedGroups: 0,
  failed: 0,
  cacheHits: 0,
} as const;

export function createInitialTranslateState(mode: CommentDisplayMode): CommentTranslateState {
  return { running: false, mode, ...EMPTY_COUNTS, failureReport: null };
}

export function resetTranslateCounts(state: CommentTranslateState): CommentTranslateState {
  return { ...state, ...EMPTY_COUNTS, failureReport: null };
}

export function applyTranslateProgress(
  state: CommentTranslateState,
  progress: Progress,
): CommentTranslateState {
  return {
    ...state,
    total: progress.total,
    done: progress.done,
    failed: progress.failed,
    cacheHits: progress.cached,
  };
}

export interface ApplyTranslateResultOptions {
  /** 作用域运行（单组重试 / 选区）：只更新 failed，概览统计保持整文件口径。 */
  scoped: boolean;
  /** 缓存恢复：不触碰既有失败诊断。 */
  cacheOnly: boolean;
  /** `cacheOnly=false` 时由调用方构造的本次诊断报告；缺省视为「无诊断」。 */
  failureReport?: CommentTranslationDiagnosticReport | null;
}

export function applyTranslateResult(
  state: CommentTranslateState,
  result: CommentTranslationResult,
  options: ApplyTranslateResultOptions,
): CommentTranslateState {
  const overview = !options.scoped || options.cacheOnly;
  return {
    ...state,
    running: false,
    failed: result.entries.filter((entry) => entry.reason !== undefined).length,
    ...(options.cacheOnly ? {} : { failureReport: options.failureReport ?? null }),
    ...(overview
      ? {
          total: result.requestedSegments,
          done: result.translatedSegments,
          codeSegments: result.skipped.codeSegments,
          skippedGroups: Object.values(result.skipped.byKind).reduce((sum, n) => sum + n, 0),
          cacheHits: result.cacheHits,
        }
      : {}),
  };
}

export function stripPendingEntries(
  entries: readonly CommentTranslationEntry[],
): CommentTranslationEntry[] {
  return entries.filter((entry) => !entry.pending);
}
