/**
 * 注释翻译状态机（React hook）：运行 / 停止 / 显示模式 / 渐进推送。
 *
 * 纯状态迁移在 commentTranslationState，执行编排在 commentTranslationExecute；
 * 本 hook 只负责生命周期、并发/代次守卫与副作用协调。
 */
import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import { isViewDestroyed } from '../api/editorViews';
import type { CommentDisplayMode, CommentTranslationEntry } from '../comment/commentTranslations';
import { commentTranslationField, setCommentTranslations } from '../comment/commentTranslations';
import type { TranslationScopeOptions } from '../comment/commentTypes';
import type { CommentTranslationResult } from '../comment/useCommentTranslation';

import { getSharedCommentCache } from './commentTranslationCacheSingleton';
import { buildDiagnosticReport, logDiagnosticReport } from './commentTranslationDiagnostics';
import { executeCommentTranslation } from './commentTranslationExecute';
import { notifyTransportFailures, summarizeTransportFailures } from './commentTranslationFailures';
import {
  applyTranslateProgress,
  applyTranslateResult,
  createInitialTranslateState,
  resetTranslateCounts,
  stripPendingEntries,
  type CommentTranslateState,
} from './commentTranslationState';

export interface UseCommentTranslationRunnerParams {
  translatable: boolean;
  filePath: string;
  projectId: ProjectId;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  agentId: string;
  modelId?: string | null;
  targetLanguage: string;
  defaultMode: CommentDisplayMode;
  content: string;
}

export function useCommentTranslationRunner(params: UseCommentTranslationRunnerParams) {
  const {
    translatable,
    filePath,
    projectId,
    editorViewRef,
    agentId,
    modelId,
    targetLanguage,
    defaultMode,
    content,
  } = params;

  const [state, setState] = useState<CommentTranslateState>(() =>
    createInitialTranslateState(defaultMode),
  );

  const abortRef = useRef<{ aborted: boolean } | null>(null);
  const runningRef = useRef(false);
  const modeRef = useRef<CommentDisplayMode>(defaultMode);
  const lastSourceRef = useRef<string | null>(null);
  const generationRef = useRef(0);

  // 配置默认模式变化时同步（不覆盖运行中的用户选择）
  const initialModeRef = useRef<CommentDisplayMode>(defaultMode);
  useEffect(() => {
    if (initialModeRef.current === defaultMode) return;
    initialModeRef.current = defaultMode;
    modeRef.current = defaultMode;
    setState((prev) => (prev.running ? prev : { ...prev, mode: defaultMode }));
  }, [defaultMode]);

  const push = useCallback(
    (mode: CommentDisplayMode, entries: readonly CommentTranslationEntry[]) => {
      const view = editorViewRef.current;
      if (!view) return;
      view.dispatch({ effects: setCommentTranslations.of({ mode, entries }) });
    },
    [editorViewRef],
  );

  const setMode = useCallback(
    (mode: CommentDisplayMode) => {
      modeRef.current = mode;
      setState((prev) => ({ ...prev, mode }));
      const view = editorViewRef.current;
      if (!view) return;
      const current = view.state.field(commentTranslationField, false);
      push(mode, current ? [...current.entries] : []);
    },
    [editorViewRef, push],
  );

  const execute = useCallback(
    async (options: TranslationScopeOptions): Promise<CommentTranslationResult | null> => {
      const { onlyGroups, rangeLines, cacheOnly = false } = options;
      if (!translatable || runningRef.current) return null;
      const view = editorViewRef.current;
      if (!view) return null;

      const scoped = onlyGroups !== undefined || rangeLines !== undefined;
      const doc = view.state.doc;
      const source = doc.toString();
      const abort = { aborted: false };
      const generation = ++generationRef.current;

      if (!cacheOnly) {
        runningRef.current = true;
        abortRef.current = abort;
        setState((prev) => ({ ...prev, running: true, failed: 0, failureReport: null }));
      }
      lastSourceRef.current = source;

      const isCurrent = () =>
        generation === generationRef.current &&
        editorViewRef.current === view &&
        !isViewDestroyed(view) &&
        // 缓存恢复在途时文档被改：旧地址的恢复结果不得写回当前视图。
        (!cacheOnly || view.state.doc === doc);

      try {
        const cache = await getSharedCommentCache();
        if (!isCurrent()) return null;

        const result = await executeCommentTranslation({
          view,
          source,
          filePath,
          projectId,
          agentId,
          modelId,
          targetLanguage,
          cache,
          signal: abort,
          isCurrent,
          // cacheOnly 不做渐进推送：恢复结果只在最终校验通过后整体应用一次，
          // 避免文档已变/代次失效时写入半套 entries。
          onUpdate: (entries) => {
            if (!cacheOnly) push(modeRef.current, entries);
          },
          onProgress: (progress) => setState((prev) => applyTranslateProgress(prev, progress)),
          ...(onlyGroups === undefined ? {} : { onlyGroups }),
          ...(rangeLines === undefined ? {} : { rangeLines }),
          ...(cacheOnly ? { cacheOnly } : {}),
        });

        if (!result || !isCurrent()) return null;

        // 无缓存命中时不覆盖现有 entries（新视图本来为空；恢复是空结果就保持原样）。
        if (!cacheOnly || result.entries.length > 0) {
          push(modeRef.current, result.entries);
        }

        const transport = summarizeTransportFailures(result);
        if (transport) notifyTransportFailures(transport);

        // 诊断报告只在这里构造一次：cacheOnly 恢复不产生报告（不触碰既有诊断）。
        const failureReport = cacheOnly
          ? null
          : buildDiagnosticReport({
              filePath,
              targetLanguage,
              agentId,
              modelId,
              failures: result.failures,
            });
        if (failureReport !== null) logDiagnosticReport(failureReport);

        setState((prev) =>
          applyTranslateResult(prev, result, { scoped, cacheOnly, failureReport }),
        );
        return result;
      } catch (error) {
        console.error('[CommentTranslation] failed:', error);
        if (isCurrent()) {
          const current = view.state.field(commentTranslationField, false);
          if (current?.entries.some((entry) => entry.pending)) {
            push(modeRef.current, stripPendingEntries(current.entries));
          }
          setState((prev) => ({ ...prev, running: false }));
        }
        return null;
      } finally {
        if (!cacheOnly) {
          runningRef.current = false;
          abortRef.current = null;
        }
      }
    },
    [translatable, editorViewRef, filePath, targetLanguage, agentId, projectId, modelId, push],
  );

  const stop = useCallback(() => {
    const abort = abortRef.current;
    if (abort) abort.aborted = true;
  }, []);

  const isBusy = useCallback(() => runningRef.current, []);

  useEffect(() => {
    if (lastSourceRef.current === null) return;
    if (lastSourceRef.current === content) return;
    push(modeRef.current, []);
    lastSourceRef.current = null;
    setState((prev) => resetTranslateCounts(prev));
  }, [content, push]);

  useEffect(
    () => () => {
      const abort = abortRef.current;
      if (abort) abort.aborted = true;
    },
    [],
  );

  return { state, setMode, execute, stop, isBusy };
}
