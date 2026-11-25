import { EditorSelection, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import { isSessionVisibleFor } from '@/features/runner';
import {
  selectedSessionForProject,
  breakpointSyncKey,
  toVisualEntries,
  useDebugStore,
} from '@/features/runner/store/debugStore';
import type { BreakpointEntry } from '@/features/runner/types';
import { useEditorStore } from '@/shared/store/editorStore';
import type { FileTab } from '@/shared/types';
import {
  getViewSnapshot,
  setViewSnapshot,
  type SerializedSelection,
} from '@/shared/utils/editorViewState';

import { registerEditorInsertPort, unregisterEditorInsertPort } from '../api/editorInsertPort';
import { editorIdentityOfTab, registerEditorView, unregisterEditorView } from '../api/editorViews';
import { resolveDebugHighlightLine } from '../stopMatch';

import { applyDebugCurrentLine } from './useBreakpointGutter';

interface UseEditorViewSnapshotParams {
  tabKey: string;
  tabId: string;
  tab: FileTab;
  absFilePath: string;
  bpSyncEffect: (entries: readonly BreakpointEntry[]) => StateEffect<readonly BreakpointEntry[]>;
  lastSyncedBpKeyRef: React.MutableRefObject<string>;
  setSelectionLines: (sel: { startLine: number; endLine: number } | null) => void;
  setToolbarPos: (pos: { top: number; left: number } | null) => void;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  setEditorViewEpoch: (updater: (n: number) => number) => void;
  /**
   * 消费用户意图导航目标（useNavigateGoal 装配）。onCreateEditor 内调用：
   * 返回 true 表示本视图已认领目标（调用方跳过快照恢复）；兑现机制（就绪屏障 +
   * 货币性）在 useNavigateGoal，本 hook 只负责「目标优先于快照」的顺序。
   */
  consumeOnViewCreate: () => boolean;
}

/**
 * CodeMirror 视图生命周期：scrollTop/selection 快照保存与恢复、
 * 挂载时优先消费用户意图跳转目标（订阅/重放路径见 `useNavigateGoal`；
 * 调试停点跟随走 `useDebugStopReveal` 的派生链）、
 * 卸载兜底保存、status bar 光标同步。
 */
export function useEditorViewSnapshot({
  tabKey,
  tabId,
  tab,
  absFilePath,
  bpSyncEffect,
  lastSyncedBpKeyRef,
  setSelectionLines,
  setToolbarPos,
  editorViewRef,
  setEditorViewEpoch,
  consumeOnViewCreate,
}: UseEditorViewSnapshotParams) {
  const editorRestoredRef = useRef(false);

  /** 文件 reload 后标记为未恢复，允许下一次 onCreateEditor 重放快照逻辑 */
  const resetEditorRestored = useCallback(() => {
    editorRestoredRef.current = false;
  }, []);

  // 把当前 EditorView 状态写回缓存
  const saveEditorSnapshot = useCallback(() => {
    const view = editorViewRef.current;
    if (!view) return;
    try {
      const selJson = view.state.selection.toJSON() as SerializedSelection;
      setViewSnapshot(tabKey, tabId, 'editor', {
        scrollTop: view.scrollDOM.scrollTop,
        selection: selJson,
      });
    } catch {
      // toJSON 极少失败；失败时仅落 scrollTop
      setViewSnapshot(tabKey, tabId, 'editor', {
        scrollTop: view.scrollDOM.scrollTop,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ref read inside callback only
  }, [tabKey, tabId]);

  // updateListener: selection / scroll / geometry 变化都更新一次缓存
  // Use a ref wrapper for the snapshot callback to avoid passing a ref-using
  // closure through useMemo, which trips the react-hooks/refs rule even though
  // the ref is only read inside the CodeMirror update listener (not during render).
  const snapshotRef = useRef(saveEditorSnapshot);
  useEffect(() => {
    snapshotRef.current = saveEditorSnapshot;
  }, [saveEditorSnapshot]);

  const viewStateExt = useMemo(() => {
    // The update listener callback below accesses snapshotRef.current(), but that
    // only runs inside the CodeMirror update listener — never during render.
    // eslint-disable-next-line react-hooks/refs
    return EditorView.updateListener.of((u) => {
      const view = u.view;

      if (u.selectionSet || u.geometryChanged || u.viewportChanged || u.docChanged) {
        // eslint-disable-next-line react-hooks/refs
        snapshotRef.current();
      }

      // Update cursor position for the StatusBar
      if (u.selectionSet || u.docChanged) {
        const pos = view.state.selection.main.head;
        const lineObj = view.state.doc.lineAt(pos);
        useEditorStore.getState().setCursorPosition({
          line: lineObj.number,
          col: pos - lineObj.from,
        });
      }

      // Extract selection lines for AI toolbar
      if (u.selectionSet) {
        const sel = view.state.selection.main;
        if (!sel.empty) {
          const fromLine = view.state.doc.lineAt(sel.from).number;
          const toLine = view.state.doc.lineAt(sel.to).number;
          setSelectionLines({ startLine: fromLine, endLine: toLine });

          const coords = view.coordsAtPos(sel.to);
          if (coords) {
            setToolbarPos({
              top: coords.bottom + 4,
              left: coords.left,
            });
          }
        } else {
          setSelectionLines(null);
          setToolbarPos(null);
        }
      }
    });
  }, [setSelectionLines, setToolbarPos]);

  // CodeMirror 初始化完成后：捕获 view 引用，恢复上次的 scrollTop/selection
  const handleCreateEditor = useCallback(
    (view: EditorView) => {
      editorViewRef.current = view;
      // 登记到全局注册表：跨面板的编辑（codeAction / workspace/applyEdit）要按
      // document uri 找回这个视图。项目根取自项目对象，不在本处推导。
      const viewIdentity = editorIdentityOfTab(tab.workspace.projectId, absFilePath);
      if (viewIdentity) registerEditorView(viewIdentity, view);
      // 登记到插入端口注册表（文件拖拽 / 面板投递的仲裁目标之一）：身份用 (tabKey, tabId)，
      // DOM 根就是 CodeMirror 自己的节点，插入走 `replaceSelection`（编辑器域自管，见
      // `api/editorInsertPort.ts`；`shared/inputs` 不知道 `features/editor` 的存在）。
      registerEditorInsertPort(tabKey, tabId, view);
      setEditorViewEpoch((n) => n + 1);
      // Apply any breakpoints already in the store (effect may have run before view existed)
      const dbgBp = useDebugStore.getState();
      const rawEntries = dbgBp.breakpoints[tab.workspace.projectId]?.[absFilePath] ?? [];
      const muted = tab.workspace.projectId
        ? !!dbgBp.breakpointsMuted[tab.workspace.projectId]
        : false;
      const visualEntries = toVisualEntries(rawEntries, muted);
      lastSyncedBpKeyRef.current = breakpointSyncKey(absFilePath, visualEntries);
      view.dispatch({ effects: bpSyncEffect(visualEntries) });
      // Re-apply debug current-line if we stopped before the editor mounted.
      const dbg = useDebugStore.getState();
      const snapshotRecord = selectedSessionForProject(dbg, tab.workspace.projectId);
      const snapshotSession = snapshotRecord?.info ?? null;
      // 快照恢复只属于本 tab 项目的选中会话：跨项目残留停点不得在别的项目编辑器上画线（#14）。
      const snapshotVisible = isSessionVisibleFor(snapshotSession, tab.workspace.projectId);
      const hl = resolveDebugHighlightLine(
        absFilePath,
        snapshotVisible ? (snapshotRecord?.location ?? null) : null,
        snapshotVisible ? (snapshotSession?.status ?? null) : null,
      );
      applyDebugCurrentLine(view, hl);
      if (editorRestoredRef.current) return;

      // 用户意图导航目标优先于快照恢复（刚因跳转创建的视图不该被旧快照拉回旧位置）；
      // 兑现机制（就绪屏障 + 货币性）在 useNavigateGoal。
      if (consumeOnViewCreate()) {
        editorRestoredRef.current = true;
        return;
      }

      const snap = getViewSnapshot(tabKey, tabId, 'editor');
      if (!snap) {
        editorRestoredRef.current = true;
        return;
      }

      // 等下一帧让 CodeMirror 完成首屏 measure 再 scroll，避免被覆盖
      requestAnimationFrame(() => {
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
          const maxScroll = Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight);
          view.scrollDOM.scrollTop = Math.min(snap.scrollTop, maxScroll);
        } catch (e) {
          console.warn('[FileEditor] restore editor view failed', e);
        } finally {
          editorRestoredRef.current = true;
        }
      });
    },
    [
      tabKey,
      tabId,
      tab.workspace.projectId,
      absFilePath,
      bpSyncEffect,
      editorViewRef,
      lastSyncedBpKeyRef,
      setEditorViewEpoch,
      consumeOnViewCreate,
    ],
  );

  // 卸载兜底：再保存一次（updateListener 大多已覆盖，但保险起见）
  useEffect(() => {
    return () => {
      saveEditorSnapshot();
      // 注销：注册表必须随视图一起回收，否则会持有已销毁的 EditorView（V8 堆泄漏）。
      const viewIdentity = editorIdentityOfTab(tab.workspace.projectId, absFilePath);
      if (viewIdentity) unregisterEditorView(viewIdentity);
      unregisterEditorInsertPort(tabKey, tabId);
      editorViewRef.current = null;
      editorRestoredRef.current = false;
    };
  }, [saveEditorSnapshot, editorViewRef, tab.workspace.projectId, absFilePath, tabKey, tabId]);

  return { handleCreateEditor, viewStateExt, resetEditorRestored };
}
