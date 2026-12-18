import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { useMemo, useRef } from 'react';

import { useEditorStore } from '@/shared/store/editorStore';

import {
  isEditorCompositionActive,
  isEditorCompositionUpdate,
  onEditorCompositionSettled,
} from '../api/editorComposition';
import { createFramePublisher } from '../utils/framePublisher';

export interface ViewStatePublisherParams {
  /** 抓取 scrollTop / selection 快照（读 `scrollTop` 会强制同步布局）。 */
  saveSnapshot: () => void;
  setSelectionLines: (sel: { startLine: number; endLine: number } | null) => void;
  setToolbarPos: (pos: { top: number; left: number } | null) => void;
  /** 当前 tab 是否活动（隐藏 tab 不发布：不读布局、不写 store、不 setState）。 */
  getIsActive: () => boolean;
}

type SelectionLines = { startLine: number; endLine: number };
type ToolbarPos = { top: number; left: number };

/**
 * 选区工具条（胶囊/面板）锚点距选区下缘的竖直距离。
 * 4px 时浮层上沿几乎贴着高亮行底边，观感上「黏」在文字上；拉开到 12px 留出呼吸距离，
 * 贴边选区被边界夹紧时该间距被夹紧逻辑自然吸收（不越出编辑区）。
 */
export const SELECTION_TOOLBAR_GAP_PX = 12;

/**
 * 视图状态（快照 / 状态栏光标 / 选区 AI 工具栏）的**发布策略**。
 *
 * 为什么独立成模块：这是「什么时候发布」的策略，与视图注册 / 恢复生命周期无关。
 *
 * ## 一帧最多发布一次（T3，2026-12-16）
 *
 * `updateListener` 在同一帧内可能被多条事务连续命中（选区 + 文档 + 派生 effect）。
 * 旧实现逐事务同步执行 `saveSnapshot`（读 `scrollTop` = 强制同步布局）、
 * `setCursorPosition`（全局 store）与 `coordsAtPos` + setState —— 每帧按事务数放大。
 * 现在只累积「待发布标记」，经 rAF 合帧后一帧发布一次最终状态；布局读同帧最多一次。
 *
 * ## 值不变不写
 *
 * `setCursorPosition` 由 store 等值短路；`setSelectionLines` / `setToolbarPos` 是 React
 * setState（新对象必然重渲）→ 这里用上一轮发布值比较，等值不重复调用。
 *
 * ## 隐藏 tab 不发布
 *
 * 非活动 tab 的 EditorView 仍常驻（`display:none`）并会收到派生 dispatch。隐藏态发布
 * 只会把活动 tab 的状态栏/工具栏覆盖成别人的（且白付布局读），`getIsActive()` 为假时
 * 直接丢弃本轮待发布标记。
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
  getIsActive,
}: ViewStatePublisherParams): Extension {
  const pendingRef = useRef(false);

  /* eslint-disable react-hooks/refs -- 回调只在 CodeMirror 更新/组合 settle 期执行，不在渲染期读 ref */
  return useMemo(() => {
    // 可变盒子（不在渲染期读写；只被 CM 回调/flush 触碰）：
    // - queued：帧内累积的待发布标记，flush 时一次性消费；
    // - last*：上一轮发布值（undefined = 还没发布过），等值跳过 setState；
    // - activeView：最近一次触发事务的视图（flush 时对它发布）。
    const state = {
      queued: { snapshot: false, cursor: false, selection: false },
      lastSelectionLines: undefined as SelectionLines | null | undefined,
      lastToolbarPos: undefined as ToolbarPos | null | undefined,
      activeView: null as EditorView | null,
    };

    const hasQueued = () => state.queued.snapshot || state.queued.cursor || state.queued.selection;
    const clearQueued = () => {
      state.queued.snapshot = false;
      state.queued.cursor = false;
      state.queued.selection = false;
    };

    const publishSelection = (view: EditorView) => {
      const sel = view.state.selection.main;
      if (sel.empty) {
        if (state.lastSelectionLines !== null) {
          state.lastSelectionLines = null;
          setSelectionLines(null);
        }
        if (state.lastToolbarPos !== null) {
          state.lastToolbarPos = null;
          setToolbarPos(null);
        }
        return;
      }
      const nextLines: SelectionLines = {
        startLine: view.state.doc.lineAt(sel.from).number,
        endLine: view.state.doc.lineAt(sel.to).number,
      };
      const prevLines = state.lastSelectionLines;
      if (
        !prevLines ||
        prevLines.startLine !== nextLines.startLine ||
        prevLines.endLine !== nextLines.endLine
      ) {
        state.lastSelectionLines = nextLines;
        setSelectionLines(nextLines);
      }
      const coords = view.coordsAtPos(sel.to);
      if (!coords) return;
      const nextPos: ToolbarPos = {
        top: coords.bottom + SELECTION_TOOLBAR_GAP_PX,
        left: coords.left,
      };
      const prevPos = state.lastToolbarPos;
      if (!prevPos || prevPos.top !== nextPos.top || prevPos.left !== nextPos.left) {
        state.lastToolbarPos = nextPos;
        setToolbarPos(nextPos);
      }
    };

    const flush = () => {
      const view = state.activeView;
      if (!view || !hasQueued()) return;
      // 隐藏 tab / 已卸载：丢弃本轮（恢复可见后由后续事务重新排队）。
      if (!view.dom.isConnected || !getIsActive()) {
        clearQueued();
        return;
      }
      // 组字中：保持 queued，settle 时整体发布。
      if (isEditorCompositionActive(view)) return;
      const { snapshot, cursor, selection } = state.queued;
      clearQueued();

      // 布局读只在此处按需发生（每帧最多一次 flush）。
      if (snapshot) saveSnapshot();
      if (cursor) {
        const pos = view.state.selection.main.head;
        const lineObj = view.state.doc.lineAt(pos);
        useEditorStore.getState().setCursorPosition({
          line: lineObj.number,
          col: pos - lineObj.from,
        });
      }
      if (selection) publishSelection(view);
    };

    const frame = createFramePublisher(flush);
    const requestPublish = (view: EditorView) => {
      state.activeView = view;
      frame.schedule();
    };

    const listener = EditorView.updateListener.of((u: ViewUpdate) => {
      const view = u.view;
      const relevant = u.selectionSet || u.geometryChanged || u.viewportChanged || u.docChanged;
      if (!relevant) return;

      if (isEditorCompositionActive(view) || isEditorCompositionUpdate(u)) {
        pendingRef.current = true;
        return;
      }

      if (u.selectionSet || u.geometryChanged || u.viewportChanged || u.docChanged) {
        state.queued.snapshot = true;
      }
      // StatusBar 光标：只在真实变化时写 store（store 侧另有等值短路）。
      if (u.selectionSet || u.docChanged) state.queued.cursor = true;
      // AI 工具栏几何：只在选区变化时重算（`coordsAtPos` 是布局读取）。
      if (u.selectionSet) state.queued.selection = true;
      requestPublish(view);
    });

    const settleHook = ViewPlugin.fromClass(
      class {
        private readonly unsubscribe: () => void;

        constructor(readonly view: EditorView) {
          this.unsubscribe = onEditorCompositionSettled(view, () => {
            if (!pendingRef.current) return;
            pendingRef.current = false;
            if (!view.dom.isConnected) return;
            state.queued.snapshot = true;
            state.queued.cursor = true;
            state.queued.selection = true;
            requestPublish(view);
          });
        }

        destroy(): void {
          this.unsubscribe();
          // 卸载兜底：待发布内容同步发出（不等下一帧），再取消排队。
          frame.flushNow();
          frame.cancel();
        }
      },
    );

    return [listener, settleHook];
  }, [pendingRef, saveSnapshot, setSelectionLines, setToolbarPos, getIsActive]);
  /* eslint-enable react-hooks/refs */
}
