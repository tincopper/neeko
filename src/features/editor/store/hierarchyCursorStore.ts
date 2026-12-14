/**
 * 光标行层级提示的**数据投影**（1.4：状态栏 `⤓N` / `⤒`）。
 *
 * 为什么需要一个小 store 而不是让状态栏直接读编辑器 field：
 * - 状态栏是**跨 feature 的独立 React 树**，拿不到任何 `EditorView`；
 * - 反过来让状态栏自己去问 LSP，就会分叉出第二条请求管线（PRD R5 明确禁止）。
 *
 * 因此这里是**投影**，不是事实源：唯一写条目的是 `hierarchyCursorProjection`
 * （读 2.1 的 overlay StateField），唯一写执行器的是装配层（`useHierarchyActivation`），
 * 唯一读取者是状态栏项。语义上等价于 `editorStore.cursorPosition` 的邻居 ——
 * 谁把光标位置写进全局，谁就把同一行的层级关系写进来（同一行的两个投影）。
 *
 * **状态按「view 实例键」归属**（`projectionKey`）：`FileViewer` 保留所有 file tab 的
 * 编辑器，非活动 tab 只是 `display:none`，它们照样收 dispatch。不求归属的话，切换 tab /
 * 后台 dispatch / 关闭任一隐藏 tab 都会把活动编辑器的提示覆盖或清空 —— 状态栏显示的条目
 * 与用户眼前的文件不是同一个。规则：
 * - `setEntry(key, entry)` **覆盖**（写条目即认领，投影层保证只有活动 tab 会发布）；
 * - `clear(key)` / `setActivate(key, …)` **只在 `state.projectionKey === key` 时生效**
 *   （迟到 / 后台 / 隐藏 tab 的清理不得越权）。
 *
 * 位置在本目录（而不是 gutter 私有目录）是因为它是 **editor 域对外的公开读面**：
 * 跨 feature 只能导 `store/`（Import/Export Firewall）。展示文案经 `hierarchyGlyph`
 * 与 gutter 图标共用同一实现，因此「提示计数与 ⤓N 不一致」在结构上不可能发生。
 */
import { create } from 'zustand';

import type { HierarchyOverlayEntry } from '@/features/editor/gutter/hierarchy/hierarchyOverlay';

// 公开读面的一部分：状态栏项据此渲染，不允许自己拼字形（计数一致性的单一实现）。
export { hierarchyGlyph, hierarchyTitle } from '@/features/editor/gutter/hierarchy/hierarchyLabels';
export type { HierarchyOverlayEntry } from '@/features/editor/gutter/hierarchy/hierarchyOverlay';

/** 点击提示时的执行器（装配层注入；与 gutter 图标走同一条分流）。 */
export type HierarchyCursorActivate = (entry: HierarchyOverlayEntry) => void;

/**
 * 投影归属键 = **file tab 的 `tab.id`**（稳定 opaque 实例 id，`createFileTabId` 是唯一铸造点）。
 *
 * 它是 **view 实例键**，不是文件身份（文件身份见 `FileRef`）：同一个文件在两个 pane 里
 * 有两个编辑器、两个 id，各自投影各自的提示。文件 Rename 只迁移 `filePath`，**不换 id** ——
 * 因此改名后提示不会丢。因此也**不要**再叠 `tabKey|` 前缀：那只是给同一个身份造第二个名字。
 */
export type HierarchyProjectionKey = string;

export interface HierarchyCursorState {
  /**
   * 当前投影的**持有编辑器**（`null` = 无持有者）。
   *
   * 条目与执行器都属于它：所有「清理 / 换执行器」的写操作都按它做货币性判断，
   * 因此关闭一个隐藏 tab 不会清掉活动编辑器的提示。
   */
  projectionKey: HierarchyProjectionKey | null;
  /** 光标行（1-based）的层级关系；无关系 / 无光标 → `null`。 */
  entry: HierarchyOverlayEntry | null;
  /**
   * 点击提示时的执行器（装配层注入）。
   *
   * 为什么随投影一起暴露：点击必须与 gutter 图标走**同一条**分流
   * （0 静默 / 1 直跳 / N 开列表，`dispatchHierarchyResult`）—— 两份分流的漂移
   * 就是「图标点开列表、状态栏直接跳走」这类难以归因的行为差异。
   */
  activate: HierarchyCursorActivate | null;
  setEntry: (projectionKey: HierarchyProjectionKey, entry: HierarchyOverlayEntry | null) => void;
  setActivate: (
    projectionKey: HierarchyProjectionKey,
    activate: HierarchyCursorActivate | null,
  ) => void;
  clear: (projectionKey: HierarchyProjectionKey) => void;
}

/**
 * 每编辑器的执行器登记（**模块级旁表**，不进 state）。
 *
 * 为什么需要它：执行器由装配层在 React effect 里写、条目由投影在 CodeMirror 更新里写，
 * 两者时序不确定（扩展重建 / StrictMode 双挂载 / tab 切换）。若执行器只按「当前持有者」
 * 写入，先发布条目、后注册执行器的那一半会永久丢掉点击能力（状态栏点了没反应）。
 * 按投影键登记后，认领条目时按同样 key 取执行器 —— 与写入顺序无关。
 */
const activators = new Map<HierarchyProjectionKey, HierarchyCursorActivate>();

export const useHierarchyCursorStore = create<HierarchyCursorState>((set) => ({
  projectionKey: null,
  entry: null,
  activate: null,

  setEntry: (projectionKey, entry) =>
    set((prev) => {
      const activate = activators.get(projectionKey) ?? null;
      if (
        prev.projectionKey === projectionKey &&
        prev.entry === entry &&
        prev.activate === activate
      )
        return prev;
      return { projectionKey, entry, activate };
    }),

  setActivate: (projectionKey, activate) => {
    if (activate) activators.set(projectionKey, activate);
    else activators.delete(projectionKey);
    set((prev) => (prev.projectionKey === projectionKey ? { activate } : prev));
  },

  clear: (projectionKey) => {
    activators.delete(projectionKey);
    set((prev) =>
      prev.projectionKey === projectionKey
        ? { projectionKey: null, entry: null, activate: null }
        : prev,
    );
  },
}));
