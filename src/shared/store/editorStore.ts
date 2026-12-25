import { create } from 'zustand';

import type { DockSlot } from '@/shared/dock/types';
import type {
  EditorGroupId,
  EditorGroupState,
  EditorSplitLayout,
  ProjectTabs,
  Tab,
  TabData,
} from '@/shared/types';
import { createDefaultEditorLayout, emptyEditorGroup } from '@/shared/types/editorGroup';
import type { FileContent } from '@/shared/types/file';
import type {
  FileTabData,
  TerminalTabData,
  DiffTabData,
  HtmlPreviewTabData,
  PRDetailTabData,
  BrowserTabData,
  AgentChatTabData,
  TeamBoardTabData,
  TabKind,
} from '@/shared/types/tab';
import { emitTabActivated } from '@/shared/utils/editorActivity';
import {
  fileRefFromTabPath,
  rewriteFilePath,
  sameFile,
  type FileRef,
  type FileRenamePlan,
} from '@/shared/utils/fileRef';
import { savedBaselineOf } from '@/shared/utils/fileTabBaseline';
import { getFileName } from '@/shared/utils/fileTree';
import { tabSpaceKeyOf } from '@/shared/utils/tabIdentity';
import { MAX_TERMINAL_TABS } from '@/shared/utils/terminalTabTitle';
import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';

import { selectActiveTabId } from './editorTabSelectors';
import { resolveTabSurface } from './tabSurfacePolicy';

/**
 * Tab 关闭清理注册表（feature 解耦的按 kind 分发）。
 *
 * 各 feature 通过 `registerTabCleanup(kind, fn)` 注册其 tab 的销毁清理
 * （如 terminal 的 PTY cache 回收、browser 的 webview destroy + 状态移除）。
 * `closeTab` / `clearProjectTabs` 在移除 tab 后调用对应 handler。
 * 以此避免 feature 间（terminal ↔ browser）互相导入造成的循环依赖。
 */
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

type TabCleanupFn = (tabKey: string, tab: Tab, context: TabCleanupContext) => void;
const tabCleanupRegistry = new Map<TabKind, TabCleanupFn>();

export function registerTabCleanup(kind: TabKind, fn: TabCleanupFn): void {
  tabCleanupRegistry.set(kind, fn);
}

export function unregisterTabCleanup(kind: TabKind): void {
  tabCleanupRegistry.delete(kind);
}

function runTabCleanup(tabKey: string, tab: Tab, context: TabCleanupContext): void {
  try {
    tabCleanupRegistry.get(tab.data.kind)?.(tabKey, tab, context);
  } catch (err) {
    // 清理 handler 异常不得外溢：到此处 store 的移除变更已提交，异常不再有恢复
    // 意义，只会破坏调用方后续流程（closeTab 的事件流 / clearProjectTabs 的多键
    // 空间循环、移除项目后的 store 兜底）。注册表是对 feature 开放的扩展点，故障
    // 隔离属于分发点职责。
    console.error(`[editorStore] tab cleanup failed (kind=${tab.data.kind}, tabId=${tab.id})`, err);
  }
}

/** 布局里一条 tab 的 surface；布局缺失（未建布局的旧快照）按中心区处理。 */
function cleanupSurfaceOf(layout: EditorSplitLayout | undefined, tabId: string): TabCleanupSurface {
  if (!layout) return 'center';
  if (layout.pinnedTabIds.includes(tabId)) return 'pinned';
  if (layout.docked.left.tabIds.includes(tabId)) return 'docked-left';
  if (layout.docked.right.tabIds.includes(tabId)) return 'docked-right';
  return 'center';
}

function ensureLayout(
  layouts: Record<string, EditorSplitLayout>,
  tabKey: string,
  allTabIds: string[],
  activeTabId: string | null,
): EditorSplitLayout {
  if (layouts[tabKey]) return layouts[tabKey];
  const layout = createDefaultEditorLayout();
  layout.groups.left.tabIds = allTabIds;
  layout.groups.left.activeTabId = activeTabId;
  return layout;
}

/**
 * 字段合并规则：
 *
 * - `keep`：只有拿到**真值**才覆盖（`undefined` 读作「保持原值」）—— 挂载键 / 恢复标记；
 * - `clear`：显式 `undefined` 也是写入（**清除**）—— 切 agent 丢模型、恢复标记一次性消费。
 */
type MergeRule = 'keep' | 'clear';

/**
 * 每类 tab data 的**字段表** —— 新增字段只改这里。
 *
 * 为什么用 `Record<Exclude<keyof X, 'kind'>, MergeRule>` 而不是数组：漏登记的症状是
 * **静默 no-op**（`updateTab` 看起来成功、读回来还是旧值），而漏登记一个字段的数组是
 * 合法的 TypeScript，编译器一声不响。写成 `Record<…>` 之后，类型会强制这张表描述**整个**
 * data 形状 —— 「加字段忘登记」从运行时缺陷变成编译错误。
 */
const TERMINAL_DATA_FIELDS: Record<Exclude<keyof TerminalTabData, 'kind'>, MergeRule> = {
  agentId: 'keep',
  ptySessionId: 'keep',
  taskCommand: 'keep',
  taskConfigId: 'keep',
  rebuildKey: 'keep',
  // 一次性消费：`handleSessionCreated` 会显式传 `undefined` 把它清掉。
  // 留着它的话，PTY 重挂载 / 缓存失效会拿同一个 from 再 adopt 一次，
  // 侧栏就多出一条同名的重复会话。
  resumeFromSessionId: 'clear',
  attachSessionId: 'keep',
  // 一次性消费：TUI 起来后由 `TerminalViewBase` 打出这段文本并清空。留着它会让 tab
  // 重挂载时把同一条指令再发一次（对话里就是一条重复指令）。
  initialPrompt: 'clear',
};

const FILE_DATA_FIELDS: Record<Exclude<keyof FileTabData, 'kind'>, MergeRule> = {
  // 必填内容 / 身份字段：undefined 读作「这次不更新」。
  filePath: 'keep',
  fileName: 'keep',
  content: 'keep',
  isDirty: 'keep',
  savedContent: 'keep',
  contentRevision: 'keep',
  // 可选元数据：显式 undefined 也是写入（清除语义）。
  externallyModified: 'clear',
  initialPreviewMode: 'clear',
  isUntitled: 'clear',
  untitledName: 'clear',
  readOnly: 'clear',
  origin: 'clear',
  virtualUri: 'clear',
  externalArchive: 'clear',
};

const DIFF_DATA_FIELDS: Record<Exclude<keyof DiffTabData, 'kind'>, MergeRule> = {
  filePath: 'keep',
  fileName: 'keep',
  diffSource: 'keep',
  initialMode: 'keep',
  combined: 'keep',
  combinedFiles: 'keep',
  scrollToPath: 'keep',
};

const AGENT_CHAT_DATA_FIELDS: Record<Exclude<keyof AgentChatTabData, 'kind'>, MergeRule> = {
  agentId: 'clear',
  sessionId: 'clear',
  modelId: 'clear',
  resumeConversationId: 'clear',
  resumeNativeSessionId: 'clear',
  // 持久来源：恢复成功后仍要保留（否则侧栏重复开页 / 删除认不出活会话）。
  conversationId: 'keep',
  sourceSessionId: 'keep',
  composerDoc: 'clear',
  pendingPrompt: 'clear',
  // 队列项全部消费 / 删除后写 `undefined`：留空数组会让 tab data 带上一个
  // 无意义字段，也让「有没有队列」这件事有两个表示。
  queuedPrompts: 'clear',
};

/**
 * 按字段表合并；表内一个字段都没出现 ⇒ 不是本 kind 的 partial，**原样返回**（同一引用，
 * 调用方据此避免无意义的 re-render）。
 */
function mergeByFields<T extends { kind: string }>(
  data: T,
  partial: Record<string, unknown>,
  fields: Record<Exclude<keyof T, 'kind'>, MergeRule>,
): T {
  const keys = Object.keys(fields) as Exclude<keyof T, 'kind'>[];
  if (!keys.some((key) => key in partial)) return data;
  const next = { ...data } as Record<string, unknown>;
  for (const key of keys) {
    if (!(key in partial)) continue;
    const value = partial[key as string];
    // `keep`：`undefined` 表示「这次不更新」；`clear`：`undefined` 本身就是写入。
    if (fields[key] === 'keep' && value === undefined) continue;
    next[key as string] = value;
  }
  return next as T;
}

/**
 * 外部写入的 file 内容 = revision + 1（C2）。
 *
 * 判定只看 partial 是否携带 `content`：不带 content 的写入（标题、预览模式）不递增。
 * 同时带 `isDirty: false` 的写入（打开 / 重载）把新内容设为已保存基线；保存成功走
 * `commitSavedContent`，不经这里。
 */
function bumpFileRevision(prev: TabData, next: TabData, partial: Partial<TabData>): TabData {
  if (prev.kind !== 'file' || next.kind !== 'file') return next;
  const p = partial as Record<string, unknown>;
  if (!('content' in p) || p.content === undefined) return next;
  const nextContent = p.content as FileContent;
  // 内容未变（只改标记的调用顺带传了同一份内容）不算外部写入：
  // 否则已挂载编辑器会把自己的内容重复推一遍。
  if (prev.content.content === nextContent.content && p.isDirty !== false) return next;
  return {
    ...next,
    contentRevision: (prev.contentRevision ?? 0) + 1,
    savedContent: p.isDirty === false ? nextContent.content : next.savedContent,
  };
}

/** 把某个 file tab 的 data 替换掉，保持其它 tab 引用不变。 */
function replaceFileData(
  state: { tabs: Record<string, ProjectTabs> },
  projectId: string,
  existing: ProjectTabs,
  tabId: string,
  data: FileTabData,
): { tabs: Record<string, ProjectTabs> } {
  return {
    tabs: {
      ...state.tabs,
      [projectId]: {
        ...existing,
        tabs: existing.tabs.map((t) => (t.id === tabId ? { ...t, data } : t)),
      },
    },
  };
}

function mergeTabData(data: TabData, partial: Partial<TabData>): TabData {
  if (partial.kind !== undefined && partial.kind !== data.kind) {
    return data;
  }

  switch (data.kind) {
    case 'terminal': {
      return mergeByFields(
        data as TerminalTabData,
        partial as Record<string, unknown>,
        TERMINAL_DATA_FIELDS,
      );
    }
    case 'file': {
      return mergeByFields(
        data as FileTabData,
        partial as Record<string, unknown>,
        FILE_DATA_FIELDS,
      );
    }
    case 'diff': {
      return mergeByFields(
        data as DiffTabData,
        partial as Record<string, unknown>,
        DIFF_DATA_FIELDS,
      );
    }
    case 'html-preview': {
      const p = partial as Record<string, unknown>;
      if (!('filePath' in p)) return data;
      const d = data as HtmlPreviewTabData;
      return {
        kind: 'html-preview' as const,
        filePath: p.filePath !== undefined ? (p.filePath as string) : d.filePath,
        fileName: p.fileName !== undefined ? (p.fileName as string) : d.fileName,
      };
    }
    case 'conversation': {
      return data;
    }
    case 'prDetail': {
      const p = partial as Record<string, unknown>;
      const d = data as PRDetailTabData;
      return {
        kind: 'prDetail' as const,
        projectId: p.projectId !== undefined ? (p.projectId as ProjectId) : d.projectId,
        prNumber: p.prNumber !== undefined ? (p.prNumber as number) : d.prNumber,
        prTitle: p.prTitle !== undefined ? (p.prTitle as string) : d.prTitle,
        prState: p.prState !== undefined ? (p.prState as string) : d.prState,
        prBody: p.prBody !== undefined ? (p.prBody as string | null) : d.prBody,
        prAuthor: p.prAuthor !== undefined ? (p.prAuthor as string) : d.prAuthor,
        prCreatedAt: p.prCreatedAt !== undefined ? (p.prCreatedAt as string) : d.prCreatedAt,
        prUrl: p.prUrl !== undefined ? (p.prUrl as string) : d.prUrl,
        prHeadRef: p.prHeadRef !== undefined ? (p.prHeadRef as string) : d.prHeadRef,
        prBaseRef: p.prBaseRef !== undefined ? (p.prBaseRef as string) : d.prBaseRef,
      };
    }
    case 'browser': {
      const p = partial as Record<string, unknown>;
      const d = data as BrowserTabData;
      return {
        kind: 'browser' as const,
        url: 'url' in p ? (p.url as string) : d.url,
        favicon: 'favicon' in p ? (p.favicon as string | undefined) : d.favicon,
      };
    }
    case 'team-board': {
      // `teamId` 是 tab 的**地址**（建 tab 时写一次，永不更新；`partial` 里的同名字段
      // 故意不读）；`teamName` 只是**显示名** —— 用户改名后 tab 标题必须跟上
      // （`app/dock/wrappers/teamRenameTabs.ts`），否则 tab 栏会长期挂着一个已经不存在的队名。
      // `view` 是那个 tab 的**导航态**：唯一写入点是中央 tab 自己的头部按钮（经 `PaneContent`
      // 注入的 `onViewChange` 落 `updateTab`）。「在中间打开」已存在 tab 时只激活，不再推送视图。
      const p = partial as Record<string, unknown>;
      const d = data as TeamBoardTabData;
      return {
        kind: 'team-board' as const,
        teamId: d.teamId,
        teamName: p.teamName !== undefined ? (p.teamName as string) : d.teamName,
        view: 'view' in p ? (p.view as 'board' | 'flow') : d.view,
      };
    }
    case 'agent-chat': {
      // 逐字段规则见 `AGENT_CHAT_DATA_FIELDS`：显式 `undefined` 是**清除**语义，
      // 与 terminal 的 `keep` 相反（切 agent 丢模型、恢复标记一次性消费）。
      return mergeByFields(
        data as AgentChatTabData,
        partial as Record<string, unknown>,
        AGENT_CHAT_DATA_FIELDS,
      );
    }
    default:
      return data;
  }
}

/**
 * 把 tab 从 left/right 组移除并追加到 pinnedTabIds 末尾（多 pinned tabs 语义）。
 * 幂等：tab 已在 pinned 列表时直接返回原 layout。
 */
function applyPin(layout: EditorSplitLayout, tabId: string): EditorSplitLayout {
  if (layout.pinnedTabIds.includes(tabId)) return layout;

  const newLeftIds = layout.groups.left.tabIds.filter((id) => id !== tabId);
  const newRightIds = layout.groups.right.tabIds.filter((id) => id !== tabId);
  const stillSplit = layout.isSplit && newRightIds.length > 0;

  return {
    ...layout,
    isSplit: stillSplit,
    activeGroupId: stillSplit ? layout.activeGroupId : 'left',
    pinnedTabIds: [...layout.pinnedTabIds, tabId],
    pinnedActiveTabId: tabId,
    groups: {
      left: {
        tabIds: newLeftIds,
        activeTabId:
          layout.groups.left.activeTabId === tabId
            ? newLeftIds.length > 0
              ? newLeftIds[newLeftIds.length - 1]
              : null
            : layout.groups.left.activeTabId,
      },
      right: {
        tabIds: newRightIds,
        activeTabId:
          layout.groups.right.activeTabId === tabId
            ? newRightIds.length > 0
              ? newRightIds[newRightIds.length - 1]
              : null
            : layout.groups.right.activeTabId,
      },
    },
    // 停靠在槽位宿主的 tab 被 pin 时必须先从 docked 组剔除 —— 否则同一 tab 同时在
    // pinned 与 docked 两组里（G1 单值 surface 破裂 = 双 PTY）。
    docked: {
      left: removeTabFromGroup(layout.docked.left, tabId),
      right: removeTabFromGroup(layout.docked.right, tabId),
    },
  };
}

/**
 * 从单个组移除 tab 并修复该组前台（与 closeTab 同向：优先左邻，其次右邻，再末项，空组 null）。
 *
 * **只修本组**：跨组的 `activeGroupId` / `isSplit` 收敛属于调用方的语义，不在此处猜。
 */
function removeTabFromGroup(group: EditorGroupState, tabId: string): EditorGroupState {
  const idx = group.tabIds.indexOf(tabId);
  if (idx === -1) return group;
  const tabIds = group.tabIds.filter((id) => id !== tabId);
  if (group.activeTabId !== tabId) return { tabIds, activeTabId: group.activeTabId };
  const next = tabIds[idx - 1] ?? tabIds[idx] ?? tabIds[tabIds.length - 1] ?? null;
  return { tabIds, activeTabId: next };
}

/** 源组被移空后收拢中心分屏（与 closeTab 的收拢语义一致：不留两片空 pane）。 */
function collapseEmptySplit(layout: EditorSplitLayout): EditorSplitLayout {
  if (!layout.isSplit) return layout;
  if (layout.groups.right.tabIds.length === 0) {
    return { ...layout, isSplit: false, activeGroupId: 'left' };
  }
  if (layout.groups.left.tabIds.length === 0) {
    return {
      ...layout,
      isSplit: false,
      activeGroupId: 'left',
      groups: { left: layout.groups.right, right: emptyEditorGroup() },
    };
  }
  return layout;
}

/**
 * 从 pinned 列表移除 tab 并交接 pinnedActiveTabId（unpinTab / unpinTabTo 共用）。
 * 被移除的 tab 是当前 pinned 激活项时，激活权交给剩余第一个（无剩余则为 null）。
 */
function releaseFromPinned(
  layout: EditorSplitLayout,
  tabId: string,
): { remainingPinned: string[]; pinnedActiveTabId: string | null } {
  const remainingPinned = layout.pinnedTabIds.filter((id) => id !== tabId);
  return {
    remainingPinned,
    pinnedActiveTabId:
      layout.pinnedActiveTabId === tabId ? (remainingPinned[0] ?? null) : layout.pinnedActiveTabId,
  };
}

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

/** 用户意图导航目标的 seq 计数器（store 单实例，模块级即可）。 */
let navigateGoalSeq = 0;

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

interface EditorStoreState {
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

/**
 * tab 移除路径共用的导航目标清理（私有 helper，不对外暴露）：goal 指向的 tab 被移除后
 * 永远无法兑现，且滞留 goal 会在日后重开同文件时被陈旧目标「换弹」跳转。必须在移除
 * 动作的**同一 set 更新**内展开返回（单一突变点）；仅在真实发生移除的返回分支调用，
 * 早退分支（pinned 拒关 / tab 不存在 / tab 空间缺失）自然保留 goal。
 * `tabId` 缺省时仅按 tabKey 匹配 —— 用于整项目 tab 空间移除（clearProjectTabs）。
 */
function dropNavigateGoalFor(
  state: EditorStoreState,
  tabKey: string,
  tabId?: string,
): { navigateGoal: NavigateGoal | null } | null {
  const goal = state.navigateGoal;
  if (!goal || goal.tabKey !== tabKey) return null;
  if (tabId !== undefined && goal.tabId !== tabId) return null;
  return { navigateGoal: null };
}

/**
 * 布局里出现过的**全部** tab id（五个列表：pinned / 左 / 右 / 两个停靠槽）。
 *
 * 只给 `moveTabSpace` 的合并分支用：判断「这条 tab 是否已有归宿」不能只看 groups，
 * 否则 pinned / 停靠上的 tab 会被当成缺失而重复补进左组（同一 tab 双归属 ⇒ 双挂载）。
 */
function layoutTabIds(layout: EditorSplitLayout): string[] {
  return [
    ...layout.pinnedTabIds,
    ...layout.groups.left.tabIds,
    ...layout.groups.right.tabIds,
    ...layout.docked.left.tabIds,
    ...layout.docked.right.tabIds,
  ];
}

/** 没有布局的 tab 空间（会话恢复出来的情况）：全部落左组，首条为前台。 */
function defaultLayoutFor(tabs: readonly Tab[]): EditorSplitLayout {
  const layout = createDefaultEditorLayout();
  layout.groups.left.tabIds = tabs.map((tab) => tab.id);
  layout.groups.left.activeTabId = tabs[0]?.id ?? null;
  return layout;
}

/** 比例夹取：越界 / NaN 回落默认值（恢复快照里的数字来自磁盘，不可信）。 */
function clampRatio(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value <= 0 || value >= 1) return fallback;
  return value;
}

function groupsEqual(a: EditorGroupState, b: EditorGroupState): boolean {
  if (a.activeTabId !== b.activeTabId) return false;
  if (a.tabIds.length !== b.tabIds.length) return false;
  return a.tabIds.every((id, index) => id === b.tabIds[index]);
}

function liveLayoutIds(
  ids: readonly string[],
  liveIds: ReadonlySet<string>,
  seen: Set<string>,
): string[] {
  const result: string[] = [];
  for (const id of ids) {
    if (!liveIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function activeLayoutId(ids: readonly string[], preferred: string | null): string | null {
  return preferred && ids.includes(preferred) ? preferred : (ids[ids.length - 1] ?? null);
}

/** 布局等价（避免恢复时写入结构相同的新对象、白白触发订阅）。 */
function layoutsEqual(a: EditorSplitLayout, b: EditorSplitLayout): boolean {
  return (
    a.isSplit === b.isSplit &&
    a.ratio === b.ratio &&
    a.activeGroupId === b.activeGroupId &&
    a.pinnedActiveTabId === b.pinnedActiveTabId &&
    a.pinnedPanelRatio === b.pinnedPanelRatio &&
    a.pinnedTabIds.length === b.pinnedTabIds.length &&
    a.pinnedTabIds.every((id, index) => id === b.pinnedTabIds[index]) &&
    groupsEqual(a.groups.left, b.groups.left) &&
    groupsEqual(a.groups.right, b.groups.right) &&
    groupsEqual(a.docked.left, b.docked.left) &&
    groupsEqual(a.docked.right, b.docked.right)
  );
}

export const useEditorStore = create<EditorStoreState>((set) => ({
  tabs: {},
  editorLayout: {},
  cursorPosition: null,
  navigateGoal: null,
  lastTabActivation: null,

  addTab: (tab, targetGroup) =>
    set((state) => {
      const projectId = tabSpaceKeyOf(tab.scope);
      const existing = state.tabs[projectId];

      if (tab.data.kind === 'terminal') {
        const terminalCount = (existing?.tabs ?? []).filter(
          (t) => t.data.kind === 'terminal',
        ).length;
        // 配额门（唯一的硬门）：数字来自 `shared/utils/terminalTabTitle`，
        // 与 terminal 端口、侧栏入口同一来源。
        if (terminalCount >= MAX_TERMINAL_TABS) return state;
      }

      if (existing?.tabs.some((t) => t.id === tab.id)) return state;

      // Diff tabs: only allow one at a time, replace existing if opening a new one
      let filteredTabs = existing?.tabs ?? [];
      if (tab.data.kind === 'diff') {
        filteredTabs = filteredTabs.filter((t) => t.data.kind !== 'diff');
      }

      const projectTabs: ProjectTabs = existing
        ? { tabs: [...filteredTabs, tab] }
        : { tabs: [tab] };

      const newTabs = { ...state.tabs, [projectId]: projectTabs };

      const layout = ensureLayout(
        state.editorLayout,
        projectId,
        projectTabs.tabs.map((t) => t.id),
        tab.id,
      );
      // 落组：'pinned' 进 pinned 列表（末尾追加）并激活；其余落到指定组或
      // 缺省激活组。'pinned' 分支需把新 tab 从组里排除——ensureLayout 在
      // layout 缺失时会将 allTabIds 全塞进 left，避免 pinned/组双重归属。
      let newLayout: EditorSplitLayout;
      if (targetGroup === 'pinned') {
        newLayout = {
          ...layout,
          pinnedTabIds: [...layout.pinnedTabIds, tab.id],
          pinnedActiveTabId: tab.id,
          groups: {
            ...layout.groups,
            left: {
              ...layout.groups.left,
              tabIds: layout.groups.left.tabIds.filter((id) => id !== tab.id),
            },
            right: {
              ...layout.groups.right,
              tabIds: layout.groups.right.tabIds.filter((id) => id !== tab.id),
            },
          },
        };
      } else {
        // 新建 tab 的 surface 策略：调用方没指定落组时问一次（唯一策略点，见
        // `tabSurfacePolicy`；实现由 app 层注册）。显式 targetGroup 优先 —— 那是调用方
        // 的落组意图（`'pinned'` 更是用户的钉住意图），不该被种类策略覆盖。
        const surface = targetGroup ? null : resolveTabSurface(tab);
        // 双重守卫：策略是 app 层注册的，返回不存在的槽时不得把 tab 弄丢（静默丢 tab
        // 比落错区更难查），回落中心组。
        const dockedGroup = surface ? layout.docked[surface] : undefined;
        const activeGroupId = targetGroup ?? layout.activeGroupId;
        newLayout =
          surface && dockedGroup
            ? {
                ...layout,
                // `ensureLayout` 在 layout 缺失时会把新 tab 先塞进 left 组：必须剔除，
                // 否则一条 tab 同时属于中心与宿主（双挂载 = 双 PTY / 双 agent stream，I3）。
                groups: {
                  left: removeTabFromGroup(layout.groups.left, tab.id),
                  right: removeTabFromGroup(layout.groups.right, tab.id),
                },
                docked: {
                  ...layout.docked,
                  [surface]: {
                    tabIds: dockedGroup.tabIds.includes(tab.id)
                      ? dockedGroup.tabIds
                      : [...dockedGroup.tabIds, tab.id],
                    activeTabId: tab.id,
                  },
                },
              }
            : {
                ...layout,
                groups: {
                  ...layout.groups,
                  [activeGroupId]: {
                    ...layout.groups[activeGroupId],
                    tabIds: layout.groups[activeGroupId].tabIds.includes(tab.id)
                      ? layout.groups[activeGroupId].tabIds
                      : [...layout.groups[activeGroupId].tabIds, tab.id],
                    activeTabId: tab.id,
                  },
                },
              };
      }

      queueMicrotask(() => {
        emitTabActivated(projectId, tab.id, tab);
      });

      return {
        tabs: newTabs,
        editorLayout: { ...state.editorLayout, [projectId]: newLayout },
      };
    }),

  closeTab: (projectId, tabId) => {
    // 预取将被移除的 tab，用于按 kind 触发清理（browser 销毁 webview 等）。
    const current = useEditorStore.getState();
    const removed = current.tabs[projectId]?.tabs.find((t) => t.id === tabId);
    const pinned = current.editorLayout[projectId]?.pinnedTabIds.includes(tabId) ?? false;
    // surface 必须在移除前读：handler 拿到的 tab 对象已经不带布局归属。
    const surface = cleanupSurfaceOf(current.editorLayout[projectId], tabId);

    set((state) => {
      const existing = state.tabs[projectId];
      if (!existing) return state;

      const idx = existing.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return state;

      if (state.editorLayout[projectId]?.pinnedTabIds.includes(tabId)) return state;

      const remaining = existing.tabs.filter((t) => t.id !== tabId);
      // 前台由布局派生（`selectActiveTabId`），不再读已删除的空间级投影。
      const foreground = selectActiveTabId(state, projectId);
      let newActiveId: string | null = foreground;

      if (foreground === tabId) {
        if (remaining.length === 0) {
          newActiveId = null;
        } else {
          const layout = state.editorLayout[projectId];
          let groupId: EditorGroupId = 'left';
          if (layout?.groups.right.tabIds.includes(tabId)) groupId = 'right';
          const groupIds = layout?.groups[groupId]?.tabIds;
          const groupIdx = groupIds?.indexOf(tabId) ?? -1;

          if (groupIdx > 0) {
            newActiveId = groupIds![groupIdx - 1];
          } else if (groupIdx >= 0 && groupIds && groupIds.length > 1) {
            newActiveId = groupIds[groupIdx + 1];
          } else if (layout) {
            newActiveId = remaining[remaining.length - 1].id;
          } else {
            // No layout yet (e.g. session-restored tabs): keep the tab-bar
            // order so the adjacent tab is selected, mirroring the layout
            // branch above. Without this the active tab jumps to the last
            // remaining tab, which the UI fallback layout also misreads.
            const origIdx = idx;
            if (origIdx > 0) {
              newActiveId = remaining[origIdx - 1].id;
            } else if (remaining.length > 1) {
              newActiveId = remaining[origIdx].id;
            } else {
              newActiveId = remaining[remaining.length - 1].id;
            }
          }
        }
      }

      const newTabs = {
        ...state.tabs,
        [projectId]: { tabs: remaining },
      };

      let newEditorLayout = state.editorLayout;
      const layout = state.editorLayout[projectId];
      if (layout) {
        let groupId: EditorGroupId = 'left';
        if (layout.groups.right.tabIds.includes(tabId)) groupId = 'right';

        const updatedGroupIds = layout.groups[groupId].tabIds.filter((id) => id !== tabId);
        const groupWasActive = layout.groups[groupId].activeTabId === tabId;
        let groupNewActiveId = layout.groups[groupId].activeTabId;

        if (groupWasActive) {
          if (updatedGroupIds.length === 0) {
            groupNewActiveId = null;
          } else {
            const oldIdx = layout.groups[groupId].tabIds.indexOf(tabId);
            const prev = oldIdx > 0 ? layout.groups[groupId].tabIds[oldIdx - 1] : null;
            const next =
              oldIdx < layout.groups[groupId].tabIds.length - 1
                ? layout.groups[groupId].tabIds[oldIdx + 1]
                : null;
            if (prev && updatedGroupIds.includes(prev)) {
              groupNewActiveId = prev;
            } else if (next && updatedGroupIds.includes(next)) {
              groupNewActiveId = next;
            } else {
              groupNewActiveId = updatedGroupIds[updatedGroupIds.length - 1];
            }
          }
        }

        let newLayout: EditorSplitLayout = {
          ...layout,
          groups: {
            ...layout.groups,
            [groupId]: {
              ...layout.groups[groupId],
              tabIds: updatedGroupIds,
              activeTabId: groupNewActiveId,
            },
          },
        };

        if (newLayout.isSplit && newLayout.groups.right.tabIds.length === 0) {
          newLayout = {
            ...newLayout,
            isSplit: false,
            activeGroupId: 'left',
          };
        }

        if (newLayout.isSplit && newLayout.groups.left.tabIds.length === 0) {
          newLayout = {
            ...newLayout,
            isSplit: false,
            activeGroupId: 'left',
            groups: {
              left: newLayout.groups.right,
              right: { tabIds: [], activeTabId: null },
            },
          };
        }

        // Ensure activeGroupId points to the group containing newActiveId.
        // Without this, closing the last tab in the active group while tabs
        // remain in the other group leaves a blank content area.
        if (newActiveId && newLayout.isSplit) {
          const leftHasTab = newLayout.groups.left.tabIds.includes(newActiveId);
          const rightHasTab = newLayout.groups.right.tabIds.includes(newActiveId);
          if (leftHasTab && !rightHasTab) {
            newLayout = { ...newLayout, activeGroupId: 'left' };
          } else if (rightHasTab && !leftHasTab) {
            newLayout = { ...newLayout, activeGroupId: 'right' };
          }
        }

        // 停靠在槽位宿主的 tab：同样从所在 docked 组剔除并修复该组前台（G1 单值 surface）
        const dockedSlot: DockSlot | null = layout.docked.left.tabIds.includes(tabId)
          ? 'left'
          : layout.docked.right.tabIds.includes(tabId)
            ? 'right'
            : null;
        if (dockedSlot) {
          newLayout = {
            ...newLayout,
            docked: {
              ...newLayout.docked,
              [dockedSlot]: removeTabFromGroup(newLayout.docked[dockedSlot], tabId),
            },
          };
        }

        newEditorLayout = { ...state.editorLayout, [projectId]: newLayout };
      } else if (remaining.length > 0) {
        // 不变量 I1（有 tab 的空间必有 layout）成立后本分支不可达，保留作防御：
        // 缺失 layout 时建一份与剩余 tab 同步的 layout，前台落到一个存活 tab（本节
        // 依赖的旧字段 `existing.activeTabId` 已删除，故用 remaining 推导）。
        const created = ensureLayout(
          state.editorLayout,
          projectId,
          remaining.map((t) => t.id),
          newActiveId ?? remaining[remaining.length - 1].id,
        );
        newEditorLayout = { ...state.editorLayout, [projectId]: created };
      }

      return {
        tabs: newTabs,
        editorLayout: newEditorLayout,
        // goal 指向的 tab 已随本次移除：同一 set 更新内清除，避免滞留目标日后「换弹」跳转。
        ...dropNavigateGoalFor(state, projectId, tabId),
      };
    });

    if (removed && !pinned) runTabCleanup(projectId, removed, { surface });
  },

  activateTab: (projectId, tabId) =>
    set((state) => {
      const existing = state.tabs[projectId];
      if (!existing) return state;

      if (!existing.tabs.some((t) => t.id === tabId)) return state;

      const activated = { tabKey: projectId, tabId };
      let newEditorLayout = state.editorLayout;
      const layout = state.editorLayout[projectId];
      if (layout) {
        // pinned tab 激活：只更新 pinned 面板激活状态，不把 tab 加入 left/right 组
        if (layout.pinnedTabIds.includes(tabId)) {
          newEditorLayout = {
            ...state.editorLayout,
            [projectId]: {
              ...layout,
              pinnedActiveTabId: tabId,
            },
          };
        } else if (layout.docked.left.tabIds.includes(tabId)) {
          // 停靠 tab：只改它所在宿主组的前台（不动中心 activeGroupId —— 两个 surface 正交）
          newEditorLayout =
            layout.docked.left.activeTabId === tabId
              ? state.editorLayout
              : {
                  ...state.editorLayout,
                  [projectId]: {
                    ...layout,
                    docked: {
                      ...layout.docked,
                      left: { ...layout.docked.left, activeTabId: tabId },
                    },
                  },
                };
        } else if (layout.docked.right.tabIds.includes(tabId)) {
          newEditorLayout =
            layout.docked.right.activeTabId === tabId
              ? state.editorLayout
              : {
                  ...state.editorLayout,
                  [projectId]: {
                    ...layout,
                    docked: {
                      ...layout.docked,
                      right: { ...layout.docked.right, activeTabId: tabId },
                    },
                  },
                };
        } else {
          let groupId: EditorGroupId = layout.activeGroupId;
          if (layout.groups.right.tabIds.includes(tabId)) groupId = 'right';
          else if (layout.groups.left.tabIds.includes(tabId)) groupId = 'left';
          newEditorLayout = {
            ...state.editorLayout,
            [projectId]: {
              ...layout,
              activeGroupId: groupId,
              groups: {
                ...layout.groups,
                [groupId]: {
                  ...layout.groups[groupId],
                  activeTabId: tabId,
                },
              },
            },
          };
        }
      } else {
        // 不变量 I1 成立后本分支不可达，保留作防御（缺失 layout 时建一份）。
        newEditorLayout = {
          ...state.editorLayout,
          [projectId]: ensureLayout(
            state.editorLayout,
            projectId,
            existing.tabs.map((t) => t.id),
            tabId,
          ),
        };
      }

      // Notify listeners after state is applied (MRU / recent files).
      queueMicrotask(() => {
        const tabs = useEditorStore.getState().tabs[projectId];
        const tab = tabs?.tabs.find((t) => t.id === tabId);
        emitTabActivated(projectId, tabId, tab);
      });

      // 激活 = 写布局（组激活 / pinned 两分支不变）；空间级与顶层投影字段已删除。
      // 同时记下「谁刚被点」—— 侧栏在中心与 dock 都有会话时据此决定高亮哪一行。
      return { editorLayout: newEditorLayout, lastTabActivation: activated };
    }),

  updateTab: (projectId, tabId, partial) =>
    set((state) => {
      const existing = state.tabs[projectId];
      if (!existing) return state;

      const target = existing.tabs.find((t) => t.id === tabId);
      if (!target) return state;

      const updatedData = mergeTabData(target.data, partial);
      // C2：file 内容的写入来自外部（打开 / 重载 / LSP / 保存）—— 递增 revision 让已挂载
      // 编辑器把新文本推入视图。编辑器回写走 syncEditorContent，不经过这里。
      const withRevision = bumpFileRevision(target.data, updatedData, partial);
      const updatedTab: Tab = {
        ...target,
        data: withRevision,
        title: partial.title !== undefined ? partial.title : target.title,
      };

      return {
        tabs: {
          ...state.tabs,
          [projectId]: {
            ...existing,
            tabs: existing.tabs.map((t) => (t.id === tabId ? updatedTab : t)),
          },
        },
      };
    }),

  syncEditorContent: (projectId, tabId, content) =>
    set((state) => {
      const existing = state.tabs[projectId];
      const target = existing?.tabs.find((t) => t.id === tabId);
      if (!existing || !target || target.data.kind !== 'file') return state;
      const data = target.data;
      if (data.content.content === content) return state;
      // 首次回写先把「打开即基线」落成具体值：否则后续每次回写都会把上一次内容当基线，
      // 撤销回原样永远判脏。
      const baseline = savedBaselineOf(data);
      const updated: FileTabData = {
        ...data,
        content: { ...data.content, content, size: content.length },
        isDirty: content !== baseline,
        savedContent: baseline,
      };
      return replaceFileData(state, projectId, existing, tabId, updated);
    }),

  markEditorDirty: (projectId, tabId) =>
    set((state) => {
      const existing = state.tabs[projectId];
      const target = existing?.tabs.find((t) => t.id === tabId);
      if (!existing || !target || target.data.kind !== 'file' || target.data.isDirty) return state;
      return replaceFileData(state, projectId, existing, tabId, {
        ...target.data,
        isDirty: true,
      });
    }),

  commitSavedContent: (projectId, tabId, content) =>
    set((state) => {
      const existing = state.tabs[projectId];
      const target = existing?.tabs.find((t) => t.id === tabId);
      if (!existing || !target || target.data.kind !== 'file') return state;
      const data = target.data;
      const snapshot = data.content.content;
      // 写盘是一次异步动作：内容为 `content`，但用户在写盘期间可能又输入（快照更新）。
      // 此时**不得**把快照回退成 `content` —— 保留更新后的快照，只把基线推进到 `content`，
      // 脏标记按 R2.3 重新判定。正常路径（快照 == 保存内容）仍然清脏。
      const nextDirty = snapshot !== content;
      if (data.savedContent === content && !nextDirty && snapshot === content) return state;
      return replaceFileData(state, projectId, existing, tabId, {
        ...data,
        // 快照比保存内容新时保持原样（含 size），否则接受保存内容。
        content: nextDirty ? data.content : { ...data.content, content, size: content.length },
        savedContent: content,
        isDirty: nextDirty,
      });
    }),

  migrateFileTabPaths: (tabKey, plan, options) => {
    let result: FileTabMigrationResult = { ok: false, reason: 'no-space' };

    set((state) => {
      const existing = state.tabs[tabKey];
      if (!existing) {
        result = { ok: false, reason: 'no-space' };
        return state;
      }

      // 1a. 路径计划命中的 tab → 新地址（未命中的 tab 一个字段都不碰）。
      //     改写规则唯一：`rewriteFilePath`（段边界 + 形态保持 + 虚拟 FileRef 不参与）。
      //     空地址 tab 不参与路径匹配：`''` 不是任何文件的地址，计划无法选中它。
      const rewrites = new Map<string, string>();
      for (const tab of existing.tabs) {
        if (tab.data.kind !== 'file' || !tab.data.filePath) continue;
        const nextPath = rewriteFilePath(plan, tab.data.filePath);
        if (nextPath === null || nextPath === tab.data.filePath) continue;
        rewrites.set(tab.id, nextPath);
      }

      // 1b. 首次赋址（untitled → Save As）：只有调用方**点名**的无地址 tab 命中 ——
      //     多条 untitled tab 的空地址彼此不可区分，靠路径计划选目标必然选错 / 撞车。
      //     计划本身必须声明「无旧地址」（`oldPath` 为空），否则是普通 Rename，不参与赋址。
      if (options?.assignTabId && !plan.oldPath) {
        const target = existing.tabs.find((tab) => tab.id === options.assignTabId);
        if (target?.data.kind === 'file' && !target.data.filePath) {
          const nextPath = rewriteFilePath(plan, '');
          if (nextPath !== null) rewrites.set(target.id, nextPath);
        }
      }

      if (rewrites.size === 0) {
        result = { ok: true, migrated: 0 };
        return state;
      }

      // 2. 冲突预检（写入前全量判定）：新地址不得与「未受影响 tab」或「另一个受影响 tab」
      //    指向同一文件 —— 否则同一个 FileRef 会被两条 tab 同时代表（重复身份）。
      //    判定走 `sameFile`：相对/绝对/反斜杠形态在此收敛，不做字符串比较。
      const claimed: FileRef[] = [];
      for (const tab of existing.tabs) {
        if (tab.data.kind !== 'file' || rewrites.has(tab.id)) continue;
        // 空地址（untitled 尚无资源地址）不占用任何身份。
        if (!tab.data.filePath) continue;
        claimed.push(fileRefFromTabPath(plan.root, tab.data.filePath));
      }
      for (const nextPath of rewrites.values()) {
        const nextRef = fileRefFromTabPath(plan.root, nextPath);
        if (claimed.some((ref) => sameFile(ref, nextRef))) {
          result = { ok: false, reason: 'conflict' };
          return state;
        }
        claimed.push(nextRef);
      }

      // 3. 单次提交：只改地址与展示字段，id / 布局 / 内容 / 脏状态 / revision 原样。
      const tabs = existing.tabs.map((tab) => {
        const nextPath = rewrites.get(tab.id);
        if (nextPath === undefined || tab.data.kind !== 'file') return tab;
        const fileName = getFileName(nextPath);
        return { ...tab, title: fileName, data: { ...tab.data, filePath: nextPath, fileName } };
      });

      result = { ok: true, migrated: rewrites.size };
      return { tabs: { ...state.tabs, [tabKey]: { ...existing, tabs } } };
    });

    return result;
  },

  clearProjectTabs: (projectId) => {
    const existing = useEditorStore.getState().tabs[projectId];

    set((state) => {
      const existingTabs = state.tabs[projectId];
      if (!existingTabs) return state;

      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { [projectId]: _tmp, ...rest } = state.tabs;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { [projectId]: _tmp2, ...restLayouts } = state.editorLayout;
      return {
        tabs: rest,
        editorLayout: restLayouts,
        // 整项目 tab 空间被移除：该项目键下的 goal 一并清除（不限 tabId）。
        ...dropNavigateGoalFor(state, projectId),
      };
    });

    if (existing) {
      for (const tab of existing.tabs) {
        // 整片 tab 空间被拆除：surface 已不存在（布局随空间一起移除）。按中心区
        // 处理 = **保留**会话，由调用方（删单元 / 删项目）按自己的顺序结束进程；
        // 反向（在此结束）会破坏「先关 tab，再删条目」的唯一顺序。
        runTabCleanup(projectId, tab, { surface: 'center' });
      }
    }
  },

  moveTabSpace: (fromKey, toKey) =>
    set((state) => {
      if (fromKey === toKey) return state;
      const fromTabs = state.tabs[fromKey];
      if (!fromTabs) return state;

      // tab 自身地址必须一起改：`tabSpaceKeyOf(scope)` 是 store 键的唯一推导源，
      // scope 留在旧地址就会让下一次 addTab / 清理落回一个已经空掉的空间。
      const targetSession = WorkspaceSession.fromKey(toKey);
      if (!targetSession) {
        console.warn('[editorStore] moveTabSpace: target key is not a workspace key', toKey);
      }
      const movedTabs: Tab[] = fromTabs.tabs.map((tab) =>
        tab.scope.kind === 'workspace' && targetSession
          ? { ...tab, scope: { kind: 'workspace', session: targetSession } }
          : tab,
      );

      const existing = state.tabs[toKey];
      const nextTabs: Record<string, ProjectTabs> = { ...state.tabs };
      delete nextTabs[fromKey];
      nextTabs[toKey] = existing ? { tabs: [...existing.tabs, ...movedTabs] } : { tabs: movedTabs };

      const movedLayout = state.editorLayout[fromKey] ?? defaultLayoutFor(movedTabs);
      const nextLayouts: Record<string, EditorSplitLayout> = { ...state.editorLayout };
      delete nextLayouts[fromKey];
      const targetLayout = state.editorLayout[toKey];
      if (!targetLayout) {
        // 主路径：整份布局换键（分屏 / 前端 / 比例 / pinned / 停靠全部保留）。
        nextLayouts[toKey] = movedLayout;
      } else {
        // 退化路径（目标键上已有残留空间）：只补可达性 —— 搬来的 id 若在目标布局里没有任何
        // 归宿，就追加进左组（**可达性优先于分屏细节**：那一份布局的左右分布不保证保留）。
        const present = new Set(layoutTabIds(targetLayout));
        const missing = layoutTabIds(movedLayout).filter((id) => !present.has(id));
        const leftIds = [...targetLayout.groups.left.tabIds, ...missing];
        const leftActive = targetLayout.groups.left.activeTabId;
        nextLayouts[toKey] = {
          ...targetLayout,
          groups: {
            ...targetLayout.groups,
            left: {
              tabIds: leftIds,
              activeTabId:
                leftActive && leftIds.includes(leftActive) ? leftActive : (leftIds[0] ?? null),
            },
          },
        };
      }

      return {
        tabs: nextTabs,
        editorLayout: nextLayouts,
        // 旧键上的意图导航已不可兑现（重开同文件时会被陈旧目标「换弹」跳转）。
        ...dropNavigateGoalFor(state, fromKey),
      };
    }),

  restoreLayout: (tabKey, persisted) =>
    set((state) => {
      const existing = state.tabs[tabKey];
      if (!existing || existing.tabs.length === 0) return state;

      const liveIds = existing.tabs.map((tab) => tab.id);
      const liveSet = new Set(liveIds);

      // 只保留仍存活的 id，且每个 id 至多归属一个 surface（G1 单值 surface）。
      const seen = new Set<string>();
      const leftIds = liveLayoutIds(persisted.groups.left.tabIds, liveSet, seen);
      const rightIds = liveLayoutIds(persisted.groups.right.tabIds, liveSet, seen);
      const pinnedIds = liveLayoutIds(persisted.pinnedTabIds, liveSet, seen);
      const dockLeftIds = liveLayoutIds(persisted.docked.left.tabIds, liveSet, seen);
      const dockRightIds = liveLayoutIds(persisted.docked.right.tabIds, liveSet, seen);

      // 未被快照覆盖的 tab（恢复过程中新建的）落左组，保证可达。
      for (const id of liveIds) {
        if (seen.has(id)) continue;
        seen.add(id);
        leftIds.push(id);
      }

      // 左组为空而右组有内容 ⇒ 并回左组（否则会渲染一片空 pane）。
      if (leftIds.length === 0 && rightIds.length > 0) {
        leftIds.push(...rightIds);
        rightIds.length = 0;
      }

      const leftActive = activeLayoutId(leftIds, persisted.groups.left.activeTabId);
      const rightActive = activeLayoutId(rightIds, persisted.groups.right.activeTabId);
      const pinnedActive = activeLayoutId(pinnedIds, persisted.pinnedActiveTabId);
      const dockLeftActive = activeLayoutId(dockLeftIds, persisted.docked.left.activeTabId);
      const dockRightActive = activeLayoutId(dockRightIds, persisted.docked.right.activeTabId);

      const isSplit = persisted.isSplit && leftIds.length > 0 && rightIds.length > 0;
      const activeGroupId: EditorGroupId =
        isSplit && persisted.activeGroupId === 'right' && rightActive ? 'right' : 'left';

      const next: EditorSplitLayout = {
        isSplit,
        ratio: clampRatio(persisted.ratio, 0.5),
        activeGroupId,
        groups: {
          left: { tabIds: leftIds, activeTabId: leftActive },
          right: { tabIds: rightIds, activeTabId: rightActive },
        },
        docked: {
          left: { tabIds: dockLeftIds, activeTabId: dockLeftActive },
          right: { tabIds: dockRightIds, activeTabId: dockRightActive },
        },
        pinnedTabIds: pinnedIds,
        pinnedActiveTabId: pinnedActive,
        pinnedPanelRatio: clampRatio(persisted.pinnedPanelRatio, 0.35),
      };

      const current = state.editorLayout[tabKey];
      const unchanged = current !== undefined && layoutsEqual(current, next);
      if (unchanged && state.lastTabActivation === null) return state;

      return {
        editorLayout: unchanged ? state.editorLayout : { ...state.editorLayout, [tabKey]: next },
        // 恢复后的前台唯一来源是布局（见接口注释）。
        lastTabActivation: null,
      };
    }),

  splitRight: (tabKey, tabId) =>
    set((state) => {
      const projectTabs = state.tabs[tabKey];
      if (!projectTabs) return state;
      if (!projectTabs.tabs.some((t) => t.id === tabId)) return state;

      const layout = ensureLayout(
        state.editorLayout,
        tabKey,
        projectTabs.tabs.map((t) => t.id),
        selectActiveTabId(state, tabKey),
      );

      const newLeftIds = layout.groups.left.tabIds.filter((id) => id !== tabId);
      const newRightIds = layout.isSplit
        ? layout.groups.right.tabIds.includes(tabId)
          ? layout.groups.right.tabIds
          : [...layout.groups.right.tabIds, tabId]
        : [tabId];

      const newLayout: EditorSplitLayout = {
        ...layout,
        isSplit: true,
        activeGroupId: 'right',
        groups: {
          left: {
            ...layout.groups.left,
            tabIds: newLeftIds,
            activeTabId:
              layout.groups.left.activeTabId === tabId
                ? newLeftIds.length > 0
                  ? newLeftIds[newLeftIds.length - 1]
                  : null
                : layout.groups.left.activeTabId,
          },
          right: {
            ...layout.groups.right,
            tabIds: newRightIds,
            activeTabId: tabId,
          },
        },
      };

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  moveToRight: (tabKey, tabId) =>
    set((state) => {
      const projectTabs = state.tabs[tabKey];
      if (!projectTabs) return state;
      if (!projectTabs.tabs.some((t) => t.id === tabId)) return state;

      const layout = ensureLayout(
        state.editorLayout,
        tabKey,
        projectTabs.tabs.map((t) => t.id),
        selectActiveTabId(state, tabKey),
      );

      if (layout.groups.right.tabIds.includes(tabId)) return state;

      const newLeftIds = layout.groups.left.tabIds.filter((id) => id !== tabId);
      const newRightIds = [...layout.groups.right.tabIds, tabId];

      const newLayout: EditorSplitLayout = {
        ...layout,
        isSplit: true,
        activeGroupId: 'right',
        groups: {
          left: {
            ...layout.groups.left,
            tabIds: newLeftIds,
            activeTabId:
              layout.groups.left.activeTabId === tabId
                ? newLeftIds.length > 0
                  ? newLeftIds[newLeftIds.length - 1]
                  : null
                : layout.groups.left.activeTabId,
          },
          right: {
            ...layout.groups.right,
            tabIds: newRightIds,
            activeTabId: tabId,
          },
        },
      };

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  moveToLeft: (tabKey, tabId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;

      if (layout.groups.left.tabIds.includes(tabId)) return state;

      const newRightIds = layout.groups.right.tabIds.filter((id) => id !== tabId);
      const newLeftIds = [...layout.groups.left.tabIds, tabId];

      let newLayout: EditorSplitLayout = {
        ...layout,
        activeGroupId: 'left',
        groups: {
          left: {
            ...layout.groups.left,
            tabIds: newLeftIds,
            activeTabId: tabId,
          },
          right: {
            ...layout.groups.right,
            tabIds: newRightIds,
            activeTabId: newRightIds.length > 0 ? newRightIds[newRightIds.length - 1] : null,
          },
        },
      };

      if (newLayout.groups.right.tabIds.length === 0) {
        newLayout = { ...newLayout, isSplit: false };
      }

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  dockTab: (tabKey, tabId, target) => {
    let changed = false;
    set((state) => {
      const existing = state.tabs[tabKey];
      if (!existing?.tabs.some((t) => t.id === tabId)) return state;
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;
      // R9：pinned tab 拒绝停靠（不静默 unpin —— 调用方提示，不强行改变用户钉住意图）
      if (layout.pinnedTabIds.includes(tabId)) return state;

      const centerGroupId = layout.activeGroupId;
      const targetGroup =
        target === 'center' ? layout.groups[centerGroupId] : layout.docked[target];
      // 幂等：已在目标组且已是该组前台 ⇒ 无需移动，也不写 store（不触发订阅）
      if (targetGroup.tabIds.includes(tabId) && targetGroup.activeTabId === tabId) return state;

      // 先全域移除（四组都剔一遍），再插入目标组：单帧双挂载在构造上不可能（I3）
      const groups = {
        left: removeTabFromGroup(layout.groups.left, tabId),
        right: removeTabFromGroup(layout.groups.right, tabId),
      };
      const docked = {
        left: removeTabFromGroup(layout.docked.left, tabId),
        right: removeTabFromGroup(layout.docked.right, tabId),
      };

      let next: EditorSplitLayout;
      if (target === 'center') {
        groups[centerGroupId] = {
          tabIds: [...groups[centerGroupId].tabIds, tabId],
          // 从 dock 回中心：落到激活组并激活（用户意图 = 回到中间区看它）
          activeTabId: tabId,
        };
        next = { ...layout, activeGroupId: centerGroupId, groups, docked };
      } else {
        docked[target] = {
          tabIds: [...docked[target].tabIds, tabId],
          // 移进去就该看见它
          activeTabId: tabId,
        };
        next = { ...layout, groups, docked };
      }
      next = collapseEmptySplit(next);

      changed = true;
      return { editorLayout: { ...state.editorLayout, [tabKey]: next } };
    });
    return changed;
  },

  unsplit: (tabKey) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout || !layout.isSplit) return state;

      const allTabIds = [...layout.groups.left.tabIds, ...layout.groups.right.tabIds];
      const activeTabId =
        layout.activeGroupId === 'right'
          ? layout.groups.right.activeTabId
          : layout.groups.left.activeTabId;

      const newLayout: EditorSplitLayout = {
        ...layout,
        isSplit: false,
        activeGroupId: 'left',
        groups: {
          left: {
            tabIds: allTabIds,
            activeTabId: activeTabId ?? allTabIds[allTabIds.length - 1] ?? null,
          },
          right: { tabIds: [], activeTabId: null },
        },
      };

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  setActiveGroup: (tabKey, groupId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout || layout.activeGroupId === groupId) return state;

      const newLayout: EditorSplitLayout = {
        ...layout,
        activeGroupId: groupId,
      };

      const activatedTabId = newLayout.groups[groupId].activeTabId;
      return {
        // 换 pane 即改「前台」：投影必须跟上，否则仲裁/Cmd+W 仍指向上一个 pane 的 tab。
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
        // 点了另一个 pane = 用户把「当前」转向它的前台 tab（侧栏高亮跟着换）。
        lastTabActivation: activatedTabId ? { tabKey, tabId: activatedTabId } : null,
      };
    }),

  setSplitRatio: (tabKey, ratio) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;

      const clamped = Math.max(0.3, Math.min(0.7, ratio));
      return {
        editorLayout: {
          ...state.editorLayout,
          [tabKey]: { ...layout, ratio: clamped },
        },
      };
    }),

  reorderTab: (tabKey, groupId, tabId, overId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;
      const group = layout.groups[groupId];
      if (!group) return state;

      const oldIndex = group.tabIds.indexOf(tabId);
      const newIndex = group.tabIds.indexOf(overId);
      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return state;

      const newTabIds = [...group.tabIds];
      newTabIds.splice(oldIndex, 1);
      newTabIds.splice(newIndex, 0, tabId);

      return {
        editorLayout: {
          ...state.editorLayout,
          [tabKey]: {
            ...layout,
            groups: {
              ...layout.groups,
              [groupId]: {
                ...group,
                tabIds: newTabIds,
              },
            },
          },
        },
      };
    }),

  pinTab: (tabKey, tabId) =>
    set((state) => {
      const projectTabs = state.tabs[tabKey];
      if (!projectTabs) return state;
      if (!projectTabs.tabs.some((t) => t.id === tabId)) return state;

      const layout = ensureLayout(
        state.editorLayout,
        tabKey,
        projectTabs.tabs.map((t) => t.id),
        selectActiveTabId(state, tabKey),
      );

      const newLayout = applyPin(layout, tabId);

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  unpinTab: (tabKey, tabId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout || !layout.pinnedTabIds.includes(tabId)) return state;

      const { remainingPinned, pinnedActiveTabId } = releaseFromPinned(layout, tabId);
      const leftIds = [tabId, ...layout.groups.left.tabIds.filter((id) => id !== tabId)];

      const newLayout: EditorSplitLayout = {
        ...layout,
        pinnedTabIds: remainingPinned,
        pinnedActiveTabId,
        groups: {
          ...layout.groups,
          left: {
            tabIds: leftIds,
            activeTabId: layout.groups.left.activeTabId ?? tabId,
          },
        },
      };

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  unpinTabTo: (tabKey, tabId, groupId, overId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout || !layout.pinnedTabIds.includes(tabId)) return state;
      const group = layout.groups[groupId];
      if (!group) return state;

      const { remainingPinned, pinnedActiveTabId } = releaseFromPinned(layout, tabId);
      const targetIds = group.tabIds.filter((id) => id !== tabId);
      const overIndex = overId ? targetIds.indexOf(overId) : -1;
      // 与 reorderTab 的 splice 语义一致：插到 over tab 之前；over 缺失则追加尾部
      targetIds.splice(overIndex === -1 ? targetIds.length : overIndex, 0, tabId);

      const newLayout: EditorSplitLayout = {
        ...layout,
        pinnedTabIds: remainingPinned,
        pinnedActiveTabId,
        groups: {
          ...layout.groups,
          [groupId]: {
            tabIds: targetIds,
            // 拖入的 tab 是用户主动放置，激活它（对齐 VSCode 拖拽行为）
            activeTabId: tabId,
          },
        },
      };

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  setPinnedPanelRatio: (tabKey, ratio) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;

      const clamped = Math.max(0.1, Math.min(0.75, ratio));
      return {
        editorLayout: {
          ...state.editorLayout,
          [tabKey]: { ...layout, pinnedPanelRatio: clamped },
        },
      };
    }),

  setCursorPosition: (pos) =>
    set((state) => {
      const prev = state.cursorPosition;
      // 位置未变（滚动 / 同一位置的多余事务）⇒ 不产生新快照、不通知订阅者。
      if (prev === pos) return state;
      if (prev && pos && prev.line === pos.line && prev.col === pos.col) return state;
      return { cursorPosition: pos };
    }),

  setNavigateGoal: (target) => {
    const seq = ++navigateGoalSeq;
    set(() => ({ navigateGoal: { seq, ...target } }));
    return seq;
  },

  clearNavigateGoal: (seq) =>
    set((state) => {
      const goal = state.navigateGoal;
      if (!goal || goal.seq !== seq) return state;
      return { navigateGoal: null };
    }),
}));

/**
 * 当前单元（tab 空间键 `tabKey`）的激活 tab id；无该空间 / 无激活 tab 时为 `null`。
 *
 * **命令式薄封装**：内部即 `selectActiveTabId`（前台 = 布局激活编辑器组的激活 tab），
 * 使命令式调用点签名不变、语义变为派生。渲染期用同名 selector（`useEditorStore(s =>
 * selectActiveTabId(s, tabKey))`）。
 */
export function activeTabIdOf(tabKey: string): string | null {
  return selectActiveTabId(useEditorStore.getState(), tabKey);
}
