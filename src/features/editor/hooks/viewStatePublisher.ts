import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { useMemo, useRef } from 'react';

import { useEditorStore } from '@/shared/store/editorStore';

import {
  isEditorCompositionActive,
  isEditorCompositionUpdate,
  onEditorCompositionSettled,
} from '../api/editorComposition';

export interface ViewStatePublisherParams {
  /** 抓取 scrollTop / selection 快照（读 `scrollTop` 会强制同步布局）。 */
  saveSnapshot: () => void;
  setSelectionLines: (sel: { startLine: number; endLine: number } | null) => void;
  setToolbarPos: (pos: { top: number; left: number } | null) => void;
}

/**
 * 视图状态（快照 / 状态栏光标 / 选区 AI 工具栏）的**发布策略**。
 *
 * 为什么独立成模块：这是「什么时候发布」的策略，与视图注册 / 恢复生命周期无关。
 *
 * ## 组字期间必须整体延后（2026-12-12 实机症状驱动）
 *
 * - `saveSnapshot` 读 `scrollDOM.scrollTop` —— **强制同步布局**；
 * - `setCursorPosition` 是全局 store 写入 —— 驱动状态栏与所有 editorStore 订阅者；
 * - 选区工具栏还会 `coordsAtPos`（又一次布局读取）。
 *
 * IME 组字每个拼音字符都会产生事务，上述工作若逐事务执行，会把合成文本的绘制与
 * 输入法候选窗一直压在主线程任务之后（症状：字还没显示完 / 候选列表不出现）。
 * 组字期只记 pending，settle 后一次性发布最终状态。
 */
export function useViewStatePublisher({
  saveSnapshot,
  setSelectionLines,
  setToolbarPos,
}: ViewStatePublisherParams): Extension {
  const pendingRef = useRef(false);

  /* eslint-disable react-hooks/refs -- 回调只在 CodeMirror 更新/组合 settle 期执行，不在渲染期读 ref */
  return useMemo(() => {
    const publish = (view: EditorView) => {
      saveSnapshot();
      const pos = view.state.selection.main.head;
      const lineObj = view.state.doc.lineAt(pos);
      useEditorStore.getState().setCursorPosition({
        line: lineObj.number,
        col: pos - lineObj.from,
      });

      const sel = view.state.selection.main;
      if (!sel.empty) {
        const fromLine = view.state.doc.lineAt(sel.from).number;
        const toLine = view.state.doc.lineAt(sel.to).number;
        setSelectionLines({ startLine: fromLine, endLine: toLine });
        const coords = view.coordsAtPos(sel.to);
        if (coords) setToolbarPos({ top: coords.bottom + 4, left: coords.left });
      } else {
        setSelectionLines(null);
        setToolbarPos(null);
      }
    };

    const listener = EditorView.updateListener.of((u: ViewUpdate) => {
      const view = u.view;

      if (isEditorCompositionActive(view) || isEditorCompositionUpdate(u)) {
        if (u.selectionSet || u.geometryChanged || u.viewportChanged || u.docChanged) {
          pendingRef.current = true;
        }
        return;
      }

      if (u.selectionSet || u.geometryChanged || u.viewportChanged || u.docChanged) {
        saveSnapshot();
      }

      // StatusBar 光标：只在真实变化时写 store（store 侧另有等值短路）。
      if (u.selectionSet || u.docChanged) {
        const pos = view.state.selection.main.head;
        const lineObj = view.state.doc.lineAt(pos);
        useEditorStore.getState().setCursorPosition({
          line: lineObj.number,
          col: pos - lineObj.from,
        });
      }

      // AI 工具栏：只在选区变化时重算几何（`coordsAtPos` 是布局读取）。
      if (u.selectionSet) {
        const sel = view.state.selection.main;
        if (!sel.empty) {
          const fromLine = view.state.doc.lineAt(sel.from).number;
          const toLine = view.state.doc.lineAt(sel.to).number;
          setSelectionLines({ startLine: fromLine, endLine: toLine });
          const coords = view.coordsAtPos(sel.to);
          if (coords) setToolbarPos({ top: coords.bottom + 4, left: coords.left });
        } else {
          setSelectionLines(null);
          setToolbarPos(null);
        }
      }
    });

    const settleHook = ViewPlugin.fromClass(
      class {
        private readonly unsubscribe: () => void;

        constructor(readonly view: EditorView) {
          this.unsubscribe = onEditorCompositionSettled(view, () => {
            if (!pendingRef.current) return;
            pendingRef.current = false;
            if (!view.dom.isConnected) return;
            publish(view);
          });
        }

        destroy(): void {
          this.unsubscribe();
        }
      },
    );

    return [listener, settleHook];
  }, [pendingRef, saveSnapshot, setSelectionLines, setToolbarPos]);
  /* eslint-enable react-hooks/refs */
}
