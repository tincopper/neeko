import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useRef } from 'react';

import { getViewSnapshot, targetScrollTop } from '@/shared/utils/editorViewState';

import { isViewDestroyed } from '../api/editorViews';

interface UseEditorViewRestoreParams {
  tabKey: string;
  tabId: string;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  /**
   * 消费用户意图导航目标（useNavigateGoal 装配）。onCreateEditor 内调用：
   * 返回 true 表示本视图已认领目标（调用方跳过快照恢复）；兑现机制（就绪屏障 +
   * 货币性）在 useNavigateGoal，本 hook 只负责「目标优先于快照」的顺序。
   */
  consumeOnViewCreate: () => boolean;
  /** 本 tab 是否活动（`FileViewer` 的 `display:none` 同一判据）：只做「变可见补恢复」触发，不参与能否恢复的判断。 */
  isActive: boolean;
  /**
   * 恢复写入 scrollTop 后的通知（T3 后续）：消费方维护的滚动位置缓存需同步 ——
   * 快照发布不再读 `scrollTop`（读它会强制同步布局），缓存失真会把旧位置写回快照。
   */
  onScrollTopApplied?: (scrollTop: number) => void;
}

/**
 * 编辑器视图现场恢复状态机（任务 12-15 Step 2）：
 * - `pending`：尚未恢复完成（含未测量挂起）；此时 scrollTop / selection 是初值，**不得写快照**（I2）；
 * - `done`：已恢复（或无需恢复），写入按 I1 布局盒判据放行。
 */
export function useEditorViewRestore({
  tabKey,
  tabId,
  editorViewRef,
  consumeOnViewCreate,
  isActive,
  onScrollTopApplied,
}: UseEditorViewRestoreParams) {
  const restoreRef = useRef<'pending' | 'done'>('pending');

  const isRestoreDone = useCallback(() => restoreRef.current === 'done', []);

  /**
   * 尝试恢复快照（就绪屏障 + 可重入挂起）：
   * - 经 `view.requestMeasure` 的 write 阶段武装微任务，测量完成（有布局盒）后才应用；
   * - `targetScrollTop` 返回 null（未测量）→ 保持在 `pending`，等下一次触发；
   * - 不循环 rAF 重试：隐藏 tab 的 rAF 循环每帧一次强制布局读，触发应为事件（挂载 / 变可见 / reload）。
   */
  const tryRestore = useCallback(() => {
    if (restoreRef.current === 'done') return;
    const view = editorViewRef.current;
    if (!view || isViewDestroyed(view)) return;

    // 用户意图导航目标优先于快照恢复（刚因跳转创建的视图不该被旧快照拉回旧位置）；
    // 兑现机制（就绪屏障 + 货币性）在 useNavigateGoal。
    if (consumeOnViewCreate()) {
      restoreRef.current = 'done';
      return;
    }

    const snap = getViewSnapshot(tabKey, tabId, 'editor');
    if (!snap) {
      restoreRef.current = 'done';
      return;
    }

    const apply = () => {
      // 等待期间视图可能已销毁或被替换：旧视图的快照不能落到新视图上。
      if (isViewDestroyed(view)) return;
      if (editorViewRef.current !== view) return;
      const scroller = view.scrollDOM;
      const target = targetScrollTop(snap.scrollTop, scroller.clientHeight, scroller.scrollHeight);
      if (target === null) return; // 仍无布局盒 → 留在 pending，等下一次触发
      try {
        if (snap.selection) {
          const docLen = view.state.doc.length;
          const safe = snap.selection.ranges.every((r) => r.anchor <= docLen && r.head <= docLen);
          if (safe) {
            view.dispatch({
              selection: EditorSelection.fromJSON(snap.selection),
              scrollIntoView: false,
            });
          }
        }
        scroller.scrollTop = target;
        onScrollTopApplied?.(target);
      } catch (e) {
        console.warn('[FileEditor] restore editor view failed', e);
      } finally {
        // 顺序必须在 dispatch / scrollTop 之后：否则恢复期间的 selectionSet 会写回初值。
        restoreRef.current = 'done';
      }
    };

    // 就绪屏障：CM 写阶段禁止 dispatch，故 write 只武装微任务（与 useNavigateGoal 同一手法）。
    view.requestMeasure({
      read: () => undefined,
      write: () => {
        queueMicrotask(apply);
      },
    });
  }, [tabKey, tabId, editorViewRef, consumeOnViewCreate, onScrollTopApplied]);

  /** 文件 reload / 新视图挂载后标记为未恢复，允许下一次恢复重放（重置为 pending 并立即再试）。 */
  const resetEditorRestored = useCallback(() => {
    restoreRef.current = 'pending';
    tryRestore();
  }, [tryRestore]);

  /** 视图卸载时复位状态机（不触发恢复；下一次挂载会重新判定）。 */
  const markRestorePending = useCallback(() => {
    restoreRef.current = 'pending';
  }, []);

  // 隐藏 tab 在 FileViewer 里保持挂载：变可见（有布局盒）时补一次挂起的恢复。
  // `isActive` 只做触发 —— 能否恢复统一由布局盒判据决定，避免第二套判断。
  useEffect(() => {
    if (!isActive) return;
    tryRestore();
  }, [isActive, tryRestore]);

  return { isRestoreDone, resetEditorRestored, markRestorePending };
}
