import type { StateCreator } from 'zustand';

import type { DockSlot } from '@/shared/dock/types';
import type { EditorGroupId, EditorSplitLayout, ProjectTabs, Tab, TabData } from '@/shared/types';
import type { FileRenamePlan } from '@/shared/utils/fileRef';

/**
 * tab 关闭前所在的 surface（`closeTab` 在移除 tab 之前读一次，交给 cleanup handler）。
 *
 * 为什么需要它：同一个 kind 的关闭语义随 surface 不同 —— 中心 tab 是「收起视图」
 * （会话留着，侧栏那一行仍是「点回来」的入口），dock tab 是「辅助面板关掉」
 * （会话随面板一起结束）。handler 拿到 tab 对象时已经看不到布局归属，
 * 所以判定必须在 store 移除 tab **之前**做一次。
 */
export type TabCleanupSurface = 'center' | 'docked-left' | 'docked-right' | 'pinned';

export interface TabCleanupContext {
  surface: TabCleanupSurface;
}

export type TabCleanupFn = (tabKey: string, tab: Tab, context: TabCleanupContext) => void;

/**
 * 字段合并规则：
 *
 * - `keep`：只有拿到**真值**才覆盖（`undefined` 读作「保持原值」）—— 挂载键 / 恢复标记；
 * - `clear`：显式 `undefined` 也是写入（**清除**）—— 切 agent 丢模型、恢复标记一次性消费；
 * - `ignore`：partial 里的同名字段不参与合并 —— 地址类只读字段（建 tab 时写一次）。
 */
export type MergeRule = 'keep' | 'clear' | 'ignore';

/**
 * 用户意图导航目标（定义跳转 / quick-open / 终端与任务链接 / 点断点）。
 *
 * 目标状态模型：`seq` 自增事件键提供「取代 + 货币性」判定 —— 新意图覆盖旧目标（I3），
 * 兑现回调凭 seq 复检货币性，陈旧回调不生效、也不误清新目标。
 * 兑现绑定「视图就绪」（`useNavigateGoal` 经 CodeMirror `requestMeasure` write 阶段）：
 * 成功前不丢（I1）、成功后不重放（I2）。
 * **调试停点不在此列** —— 停点跟随是「编辑器展示当前停点」的派生状态（幂等可重放），
 * 由 `useDebugStopReveal` 从停点 `location` 推出；塞进本槽会遇到「命中即清槽、
 * 兑现失败无从补偿」的时序问题（issue #13）。
 */
export interface NavigateGoal {
  /** 自增事件键：取代判定 + 陈旧回调的货币性检查。 */
  seq: number;
  tabKey: string;
  tabId: string;
  /** 1-based。 */
  line: number;
  /** 0-based。 */
  col: number;
}

/** 生产方写入的意图负载（seq 由 store 分配，调用方不感知）。 */
export interface NavigateGoalInput {
  tabKey: string;
  tabId: string;
  line: number;
  col: number;
}

/**
 * 文件资源地址迁移的结果。
 *
 * - `ok: true` 且 `migrated > 0`：受影响 tab 已一次性迁到新地址；
 * - `ok: true` 且 `migrated === 0`：没有任何 tab 命中计划（不是错误，也不产生新 state）；
 * - `conflict`：新地址与另一条 tab 的 FileRef 重合 ⇒ **一个字段都没写**（原子失败）；
 * - `no-space`：该 tab 空间不存在。
 */
export type FileTabMigrationResult =
  | { ok: true; migrated: number }
  | { ok: false; reason: 'conflict' | 'no-space' };

export interface EditorStoreState {
  tabs: Record<string, ProjectTabs>;
  editorLayout: Record<string, EditorSplitLayout>;
  cursorPosition: { line: number; col: number } | null;
  navigateGoal: NavigateGoal | null;
  /**
   * 最近一次主动激活的 tab（键 = tab 空间）。只服务侧栏「当前会话」的仲裁顺序：
   * 中心与 dock 同时有会话时，被用户点中的那条优先（见 `selectActiveSessionRefs`）。
   * **不持久化、不保存业务状态快照** —— 布局仍是前台的唯一真源，这里只记「谁刚被点」。
   */
  lastTabActivation: { tabKey: string; tabId: string } | null;

  /**
   * 新增 tab（构造律 P3）：store 键由 `tab.scope` 内部推导（`tabSpaceKeyOf`），调用方
   * 无权指定键 —— 「键 A、tab 身份 B」的 bug 类别在构造上不存在。`targetGroup` 指定
   * 落组：'pinned' 落 pinned 列表并激活；'left'/'right' 落对应组；缺省落当前激活组
   * **或**种类策略给出的 dock 槽（`tabSurfacePolicy`，未注册即回落激活组）。
   */
  addTab: (tab: Tab, targetGroup?: EditorGroupId | 'pinned') => void;
  // 注意：此处的 `projectId` 形参实为 **tab 空间键**（`WorkspaceKey | '__app__'`），非项目身份。
  closeTab: (projectId: string, tabId: string) => void;
  activateTab: (projectId: string, tabId: string) => void;
  /**
   * 通用 tab 数据写入。**file kind 的 content 写入视为外部写入**（C2）：自动
   * `contentRevision + 1`；同时带 `isDirty: false` 时（打开 / 重载）顺带把
   * `savedContent` 设为新内容。编辑器回写走 `syncEditorContent`，保存成功走
   * `commitSavedContent`（两者都不递增 revision）。
   */
  updateTab: (
    projectId: string,
    tabId: string,
    partial: Partial<TabData> & { title?: string },
  ) => void;
  /**
   * 编辑器回写通道（C2 唯一入口）：写内容快照并按 `savedContent` 重新计算 `isDirty`。
   * 不递增 `contentRevision`（否则已挂载视图会把自己的回写当成外部写入）。
   */
  syncEditorContent: (projectId: string, tabId: string, content: string) => void;
  /** 干净 → 脏的首次翻转：只置标记，不写内容（编辑器不必每键序列化整文档）。 */
  markEditorDirty: (projectId: string, tabId: string) => void;
  /**
   * 保存成功的提交（C2）：`content` 成为新基线，**不递增 revision**；`isDirty` 按
   * 「当前快照 !== 新基线」重算。
   *
   * 为什么不用 `updateTab`：保存发生在一次异步写盘之后，期间用户可能继续输入。若把保存
   * 内容当成外部写入（revision+1），已挂载编辑器会把视图回退到保存那一刻的文本，吃掉
   * 之后的按键。同理，写盘期间已产生更新快照时**保留该快照**（只推进基线并保持脏），
   * 否则会静默回退用户输入。外部写入（重载 / LSP）仍需 `updateTab`。
   */
  commitSavedContent: (projectId: string, tabId: string, content: string) => void;
  /**
   * **文件资源地址迁移的唯一入口**（文件树 Rename / Save As 共用）。
   *
   * Rename 是资源地址迁移，不是 tab 实例迁移（见任务 `12-14-opened-file-rename-tab-identity`）：
   * 本动作在**单次 `set`** 内把该 tab 空间里受 `plan` 影响的 file tab 改写成新地址，
   * 同步更新 `filePath` / `fileName` / `title`；`tab.id` 与 `editorLayout` 一字不动
   * （布局、React key、视图快照都以稳定 tab 实例 id 为身份）。
   *
   * 不变量：
   * - 内容快照 / 脏标记 / 保存基线 / `contentRevision` / 外部修改标记 / untitled 字段全部保留
   *   —— 改名不重读文件，也不丢未保存编辑；
   * - 路径改写只经 `fileRef.rewriteFilePath`（段边界 + 形态保持），消费侧不自造归一；
   * - **冲突预检先于写入**：受影响 tab 的新地址若与另一条 tab 的 FileRef 重合（`sameFile`
   *   判定，不是字符串比较），整次迁移放弃且不写任何 tab（无半迁移）；
   * - 无命中 / 无空间时不产生新 state 对象（不触发无意义通知）。
   *
   * `options.assignTabId` 是「首次赋址」的显式目标：untitled tab 尚无资源地址（`filePath`
   * 为空），路径计划无法选中它 —— 而且多条 untitled tab 的空地址彼此不可区分。
   * 因此 Save As 必须点名目标 tab；它与路径迁移共用同一次 `set` 与同一条改写规则。
   */
  migrateFileTabPaths: (
    tabKey: string,
    plan: FileRenamePlan,
    options?: { assignTabId?: string },
  ) => FileTabMigrationResult;
  clearProjectTabs: (projectId: string) => void;
  /**
   * 单元改名：把整个 tab 空间（注册表 + 布局 + tab 自身地址）
   * 从 `fromKey` 搬到 `toKey`（单个 `set`，不出现双空间帧）。
   *
   * 为什么需要：单元身份 = `WorkspaceKey` = 项目 + 路径。改名换了路径，于是
   * `tabs[key]` / `editorLayout[key]` / 每条 tab 的 `scope.session` 同时失效 ——
   * 少搬任何一件都是僵尸形态（store 里说在新单元、tab 仍挂旧 key ⇒ 不可达）。
   *
   * - `fromKey === toKey` / 该键无注册表 ⇒ 原样返回（不产生新对象）；
   * - tab 的 `scope.session` 一并改指新地址 —— 否则 `tabSpaceKeyOf` 仍推导出旧键；
   * - 目标空间已有残留（退化路径）时合并注册表（目标在前），只出现在其中一份布局里的 id
   *   补进左组：**可达性优先于分屏细节**；
   * - 旧键上的意图导航无法兑现 ⇒ 清掉。
   */
  moveTabSpace: (fromKey: string, toKey: string) => void;
  /**
   * 启动恢复：把一份**快照布局**写入该 tab 空间（单次 `set`）。
   *
   * 与常规 mutator 的分工：本动作只服务「重启恢复」这一个调用方，它接受的是
   * **不可信输入**（磁盘上的 JSON 经 `openPagesSnapshot` 解析而来），因此：
   * - 只接受当前注册表里仍存活的 tab id，且每个 id 至多归属一个 surface（G1）；
   * - 未被快照覆盖的 tab 落左组（恢复过程中新建的 tab 必须可达）；
   * - 左组为空而右组有内容时并回左组（否则渲染一片空 pane）；
   * - 失效的激活位回落到该组末条存活 tab。
   *
   * 没有有效 tab 时**不创建**空 tab 空间（返回原 state）。
   *
   * 同时**清掉 `lastTabActivation`**：恢复过程会走 `addTab` / `activateTab`，最后建出来的
   * 会话 tab 会留在「最近被点」的记账上，从而盖过快照里的前台（`selectCurrentTabId`
   * 优先读它）。恢复后的前台唯一来源应当是布局。
   */
  restoreLayout: (tabKey: string, layout: EditorSplitLayout) => void;

  splitRight: (tabKey: string, tabId: string) => void;
  moveToRight: (tabKey: string, tabId: string) => void;
  moveToLeft: (tabKey: string, tabId: string) => void;
  /**
   * 把 tab **原子地**移入某个 surface（`'center'` = 当前激活组，或某个 dock 槽）。
   *
   * 唯一的 tab surface 移动入口（G-b）：单次 `set` 内先从左/右/pinned/docked.* **全部**
   * 移除，再插入目标组 —— 分两步写会有一帧双挂载（双 PTY / 双 agent stream）。
   *
   * 返回 true 表示布局变了。返回 false 的三种情况：pinned tab（R9：拒绝，不静默 unpin）、
   * tab / layout 不存在（no-op）、已在目标组且已是该组前台（幂等，不触发订阅）。
   */
  dockTab: (tabKey: string, tabId: string, target: 'center' | DockSlot) => boolean;
  unsplit: (tabKey: string) => void;
  setActiveGroup: (tabKey: string, groupId: EditorGroupId) => void;
  setSplitRatio: (tabKey: string, ratio: number) => void;

  reorderTab: (tabKey: string, groupId: EditorGroupId, tabId: string, overId: string) => void;

  pinTab: (tabKey: string, tabId: string) => void;
  unpinTab: (tabKey: string, tabId: string) => void;
  /** 拖拽 unpin：从 pinned 移除并插入目标组（overId 之前；null 追加尾部），目标组激活该 tab。 */
  unpinTabTo: (
    tabKey: string,
    tabId: string,
    groupId: EditorGroupId,
    overId: string | null,
  ) => void;
  setPinnedPanelRatio: (tabKey: string, ratio: number) => void;

  setCursorPosition: (pos: { line: number; col: number } | null) => void;
  /**
   * 写入用户意图导航目标：seq 自增并覆盖旧目标（取代语义 —— 新意图压旧意图）。
   * 返回本次目标的 seq：生产方失败路径凭它做「只清自己」的货币性清除 ——
   * 迟到的失败清不得吞掉并发写入的新目标。兑现由 `useNavigateGoal` 绑定「视图就绪」完成。
   */
  setNavigateGoal: (target: NavigateGoalInput) => number;
  /**
   * 清除导航目标：仅当前 goal 就是该 seq 时清（货币性安全 —— 兑现回调与生产方失败路径
   * 一律凭 seq 清除自己的目标，不误伤并发新目标）。
   */
  clearNavigateGoal: (seq: number) => void;
}

export type EditorSliceCreator<T> = StateCreator<EditorStoreState, [], [], T>;
