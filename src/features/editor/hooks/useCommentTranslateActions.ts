/**
 * 注释翻译动作层（编辑器内入口）。
 *
 * 状态机在 useCommentTranslationRunner；本 hook 只暴露稳定动作（start / stop / 重试 /
 * 选区翻译 / 缓存恢复）并接上失败 chip 的重试桥。全程只推送装饰，不触碰文档。
 */
import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo } from 'react';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { CommentDisplayMode } from '../comment/commentTranslations';
import {
  DEFAULT_COMMENT_MODE,
  DEFAULT_COMMENT_TARGET_LANGUAGE,
  type LineRange,
} from '../comment/commentTypes';
import { isTranslatableCommentFile } from '../comment/isTranslatableCommentFile';

import { registerCommentTranslationController } from './commentTranslationControllerRegistry';
import { useCommentCacheRestore } from './useCommentCacheRestore';
import { useCommentRetryChipBridge } from './useCommentRetryChipBridge';
import { useCommentTranslationRunner } from './useCommentTranslationRunner';

export { __setSharedCommentCacheForTests } from './commentTranslationCacheSingleton';
export type { CommentTranslateState } from './commentTranslationState';

export interface UseCommentTranslateActionsParams {
  filePath: string;
  projectId: ProjectId;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  agentId: string;
  modelId?: string | null;
  targetLanguage?: string;
  defaultMode?: CommentDisplayMode;
  /** 当前文档内容（内容变化时清空过期译文）。 */
  content: string;
}

export function useCommentTranslateActions(params: UseCommentTranslateActionsParams) {
  const {
    filePath,
    projectId,
    editorViewRef,
    agentId,
    modelId,
    targetLanguage = DEFAULT_COMMENT_TARGET_LANGUAGE,
    defaultMode = DEFAULT_COMMENT_MODE,
    content,
  } = params;

  const translatable = useMemo(() => isTranslatableCommentFile(filePath), [filePath]);
  const { state, setMode, execute, stop, isBusy } = useCommentTranslationRunner({
    translatable,
    filePath,
    projectId,
    editorViewRef,
    agentId,
    modelId,
    targetLanguage,
    defaultMode,
    content,
  });

  const start = useCallback(async () => execute({}), [execute]);

  const retryGroup = useCallback(
    async (groupKey: number) => execute({ onlyGroups: [groupKey] }),
    [execute],
  );

  const runRange = useCallback(
    async (range: LineRange) => execute({ rangeLines: range }),
    [execute],
  );

  const restoreFromCache = useCallback(async () => execute({ cacheOnly: true }), [execute]);

  // 视图就绪（挂载已有 / 之后创建 / 重建）自动触发 cache-only 恢复；不设置 running。
  useCommentCacheRestore({
    editorViewRef,
    enabled: translatable,
    isBusy,
    restore: restoreFromCache,
  });

  useCommentRetryChipBridge(editorViewRef, (groupKey) => {
    void retryGroup(groupKey);
  });

  // 选区工具条共享本实例的状态机：每次提交重注册最新闭包，cleanup 自动注销。
  useEffect(() =>
    registerCommentTranslationController(editorViewRef, {
      supported: translatable,
      isRunning: isBusy,
      translateRange: runRange,
    }),
  );

  const retryFailed = useCallback(() => {
    void start();
  }, [start]);

  return {
    supported: translatable,
    state,
    start,
    stop,
    retryFailed,
    retryGroup,
    runRange,
    restoreFromCache,
    setMode,
  };
}
