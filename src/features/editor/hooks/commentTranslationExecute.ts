/**
 * 一次注释翻译的执行编排（无 React 状态）。
 *
 * 读取当前 EditorView 的文档与语法树、收集既有 entries、调用控制器并透传渐进回调；
 * 代次失效（isCurrent 为 false）时丢弃回调与结果。
 */
import { syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';

import { createTauriTurn } from '@/features/editor/translation/tauriTurn';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import {
  commentTranslationField,
  type CommentTranslationEntry,
} from '../comment/commentTranslations';
import type { TranslationScopeOptions } from '../comment/commentTypes';
import type { TreeLike } from '../comment/extractComments';
import type { Progress } from '../comment/translateSegments';
import type { TranslationCache } from '../comment/translationCache';
import {
  runCommentTranslation,
  type CommentTranslationResult,
} from '../comment/useCommentTranslation';

export interface ExecuteCommentTranslationOptions extends TranslationScopeOptions {
  view: EditorView;
  /** 当前文档文本（调用方已读取，避免整文档重复 toString）。 */
  source: string;
  filePath: string;
  projectId: ProjectId;
  agentId: string;
  modelId?: string | null;
  targetLanguage: string;
  cache: TranslationCache;
  signal: { aborted: boolean };
  /** 本代次是否仍有效（false 时丢弃回调与结果）。 */
  isCurrent: () => boolean;
  onUpdate: (entries: readonly CommentTranslationEntry[]) => void;
  onProgress: (progress: Progress) => void;
}

export async function executeCommentTranslation(
  options: ExecuteCommentTranslationOptions,
): Promise<CommentTranslationResult | null> {
  const {
    view,
    source,
    filePath,
    projectId,
    agentId,
    modelId,
    targetLanguage,
    cache,
    signal,
    onlyGroups,
    rangeLines,
    cacheOnly = false,
    isCurrent,
    onUpdate,
    onProgress,
  } = options;

  const tree: TreeLike | null = syntaxTree(view.state);
  const previousEntries = view.state.field(commentTranslationField, false)?.entries ?? [];

  const result = await runCommentTranslation({
    filePath,
    source,
    tree,
    targetLanguage,
    turn: cacheOnly ? undefined : createTauriTurn({ agentId, projectId, modelId }),
    cache,
    signal,
    cacheOnly,
    previousEntries,
    ...(onlyGroups === undefined ? {} : { onlyGroups }),
    ...(rangeLines === undefined ? {} : { rangeLines }),
    onUpdate: (entries) => {
      if (isCurrent()) onUpdate(entries);
    },
    onProgress: (progress) => {
      if (isCurrent()) onProgress(progress);
    },
  });

  return isCurrent() ? result : null;
}
