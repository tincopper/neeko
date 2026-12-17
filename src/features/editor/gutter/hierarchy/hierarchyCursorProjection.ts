/**
 * 光标行层级提示的**投影扩展**（1.4）。
 *
 * 零额外请求：读的是 2.1 的既有 overlay（`hierarchyOverlayField`），只做「按光标行取
 * 一条」——纯内存 `Map.get`，不是 LSP 往返。这也是 PRD R5「与 R3/R4 共用同一份语义结果，
 * 不额外发请求」的落点。
 *
 * 为什么用 ViewPlugin 而不是 React 订阅：光标与 overlay 都在 CodeMirror 状态里，
 * 事件源唯一（每次 view update）；再挂一个 store 订阅环只会引入时序差。
 *
 * **活动态门控**（`isActive`）：`FileViewer` 保留所有 file tab 的编辑器，非活动 tab 只是
 * `display:none` —— 它们同样会收到 dispatch（后台 overlay 回写、隐藏 tab 的重排），
 * 不设门控就会用隐藏文件的条目覆盖活动编辑器的提示。判据经 ref 读取（不是渲染期值），
 * 因此扩展身份保持稳定（不触发 reconfigure）。
 */
import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

import { useHierarchyCursorStore } from '../../store/hierarchyCursorStore';
import { createFramePublisher, type FramePublisher } from '../../utils/framePublisher';

import { hierarchyOverlayField, hierarchyOverlayOf } from './hierarchyOverlay';

export interface HierarchyCursorProjectionOptions {
  /** 本视图的**投影归属键**（= file tab 的 `tab.id`，view 实例键）。 */
  projectionKey: string;
  /** 本 tab 是否为活动 tab（ref 读：**非活动 tab 不得发布**）。 */
  isActive: () => boolean;
  /**
   * 本 tab 是否可编辑（只读 tab 不给跳转入口 —— 点了也开不出目标）。
   *
   * 与 run 贡献的 `when(ctx.editable)` 同源：装配层传同一个 `canEdit`，不在这里重算。
   */
  editable: boolean;
}

/**
 * 把「光标行 → overlay 条目」投影进 store（供状态栏消费）。
 *
 * 写入时机：selection / 文档 / overlay 任一变化（overlay 变化同样要重读 —— 光标不动
 * 但查询结果回来了，提示必须出现）。
 */
export function hierarchyCursorProjection({
  projectionKey,
  isActive,
}: HierarchyCursorProjectionOptions): Extension {
  return [
    hierarchyOverlayField,
    ViewPlugin.fromClass(
      class {
        private readonly frame: FramePublisher;

        constructor(view: EditorView) {
          // 发布合帧（T3）：每个事务只置一次待办，一帧最多读一次 overlay/selection 并写 store。
          this.frame = createFramePublisher(() => this.publish(view));
          this.frame.schedule();
        }

        update(): void {
          // overlay 的写入必然伴随一次 docChanged=false 的事务（effect 派发），
          // 因此这里不能只看 selectionSet/docChanged —— 一律排一次合帧发布。
          this.frame.schedule();
        }

        destroy(): void {
          this.frame.cancel();
          // 只在**自己是持有者**时清：关闭隐藏 tab 不得清掉活动编辑器的提示。
          useHierarchyCursorStore.getState().clear(projectionKey);
        }

        private publish(view: EditorView): void {
          const store = useHierarchyCursorStore.getState();
          if (!isActive()) {
            // 隐藏 tab 不发布；若自己仍是持有者（刚被切走），顺手撤回 —— 状态栏不该
            // 显示另一个文件的提示。`clear` 按投影键判定，不会误伤新持有者。
            store.clear(projectionKey);
            return;
          }
          const overlay = hierarchyOverlayOf(view.state);
          if (overlay.size === 0) {
            store.setEntry(projectionKey, null);
            return;
          }
          const pos = view.state.selection.main.head;
          const line = view.state.doc.lineAt(pos).number;
          store.setEntry(projectionKey, overlay.get(line) ?? null);
        }
      },
    ),
  ];
}
