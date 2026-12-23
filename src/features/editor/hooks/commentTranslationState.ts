/**
 * 注释翻译状态机的纯状态迁移（无 React 依赖，可独立测试）。
 *
 * 状态结构只在这里定义；`useCommentTranslationRunner` 只负责生命周期与调用顺序。
 */
import type { CommentDisplayMode, CommentTranslationEntry } from '../comment/commentTranslations';
import type { Progress } from '../comment/translateSegments';
import type { CommentTranslationResult } from '../comment/useCommentTranslation';

export interface CommentTranslateState {
  running: boolean;
  mode: CommentDisplayMode;
  total: number;
  done: number;
  codeSegments: number;
  skippedGroups: number;
  failed: number;
  cacheHits: number;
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
  return { running: false, mode, ...EMPTY_COUNTS };
}

export function resetTranslateCounts(state: CommentTranslateState): CommentTranslateState {
  return { ...state, ...EMPTY_COUNTS };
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

export function applyTranslateResult(
  state: CommentTranslateState,
  result: CommentTranslationResult,
  options: { scoped: boolean; cacheOnly: boolean },
): CommentTranslateState {
  const overview = !options.scoped || options.cacheOnly;
  return {
    ...state,
    running: false,
    failed: result.entries.filter((entry) => entry.reason !== undefined).length,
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
