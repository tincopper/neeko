/**
 * 注释译文缓存恢复：视图就绪（已挂载 / 挂载后创建）时触发一次 cache-only 回填。
 *
 * 每个 `EditorView` 实例只触发一次（StrictMode 双挂载 / 重复通知幂等）；卸载与视图销毁后
 * 的迟到结果由执行层按 generation / 视图存活守卫丢弃。不做 entries 级镜像：
 * 恢复始终重新走段级持久化缓存（红线 17）。
 */
import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useRef } from 'react';

import { isViewDestroyed, subscribeEditorViewCreated } from '../api/editorViews';

export interface UseCommentCacheRestoreParams {
  editorViewRef: React.MutableRefObject<EditorView | null>;
  /** 仅对可翻译文件启用（未知语言不自动查询缓存）。 */
  enabled: boolean;
  /** 普通翻译进行中时跳过恢复，避免抢写与无效查询。 */
  isBusy: () => boolean;
  /** 对当前视图执行 cache-only 恢复（不设置 running、不调用模型）。 */
  restore: () => Promise<unknown> | null;
}

export function useCommentCacheRestore({
  editorViewRef,
  enabled,
  isBusy,
  restore,
}: UseCommentCacheRestoreParams): void {
  const restoredViewRef = useRef<EditorView | null>(null);

  const tryRestore = useCallback(
    (view: EditorView | null) => {
      if (!enabled || !view) return;
      if (editorViewRef.current !== view) return;
      if (isViewDestroyed(view)) return;
      if (restoredViewRef.current === view) return;
      if (isBusy()) return;
      restoredViewRef.current = view;
      void restore();
    },
    [enabled, editorViewRef, isBusy, restore],
  );

  useEffect(() => {
    if (!enabled) return;
    // ① 挂载时视图已经就绪；② 之后才创建（首次挂载 / 预览切回重建 / 切 tab 重挂载）。
    tryRestore(editorViewRef.current);
    return subscribeEditorViewCreated((view) => {
      tryRestore(view);
    });
  }, [enabled, editorViewRef, tryRestore]);
}
