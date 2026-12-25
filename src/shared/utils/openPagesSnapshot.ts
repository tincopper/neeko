/**
 * 应用重启恢复（open pages）的**快照契约**：DTO、序列化 / 反序列化、localStorage 读写。
 *
 * # 快照只描述「上次 UI 想显示什么」
 *
 * 它**不**复制任何运行期事实：文件内容 / 脏标记、聊天消息、终端输出、浏览器历史栈、
 * composer 草稿、队列 prompt、回调函数一律不落盘。终端与 Agent Chat 只保存**会话引用**
 * （`sessionId`），恢复时由 live session 域按自己的事实重新决定怎么建 tab。
 *
 * 因此本模块是纯函数 + 一个 storage 边界，不含任何恢复编排（那在
 * `src/app/hooks/useOpenPagesRestore.ts`）。
 *
 * # 身份
 *
 * 空间地址存 `{ projectId, worktreePath }` **分量**，恢复时经 `WorkspaceSession.of` 重建 ——
 * 不从 `WorkspaceKey` 字符串拆装（红线 12：key 的 mint / codec 只有 workspaceRef 一处）。
 */
import { isAppView, type AppView } from '@/shared/store/appViewStore';
import type { EditorSplitLayout, ProjectTabs, Tab } from '@/shared/types';
import type { ExternalArchiveLocator, FileOrigin } from '@/shared/types/file';
import type { DiffRevision } from '@/shared/types/git';
import { getFileName } from '@/shared/utils/fileTree';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

/** localStorage 键。改动它等于放弃所有旧快照（无迁移链，见 `OPEN_PAGES_SNAPSHOT_VERSION`）。 */
export const OPEN_PAGES_STORAGE_KEY = 'neeko.open-pages.v1';

/** 快照版本。当前只有 1；未知版本一律丢弃（不做猜测式迁移）。 */
export const OPEN_PAGES_SNAPSHOT_VERSION = 1;

/** 单次快照的 tab 上限（防御性：异常状态下别把 localStorage 写爆）。 */
export const OPEN_PAGES_MAX_TABS = 256;

/** 单次快照的序列化字节上限。超限保留旧值并记录错误。 */
export const OPEN_PAGES_MAX_BYTES = 512 * 1024;

/** 单个字符串字段的上限（路径 / 标题 / URL 都受它约束）。 */
const MAX_FIELD_LENGTH = 4096;

/** 单个数组字段（合并 diff 的文件清单）的上限。 */
const MAX_LIST_LENGTH = 64;

export interface PersistedWorkspaceRef {
  projectId: string;
  worktreePath: string | null;
}

export interface PersistedFileTab {
  kind: 'file';
  id: string;
  title: string;
  filePath: string;
  fileName: string;
  readOnly?: boolean;
  origin?: FileOrigin;
  virtualUri?: string;
  externalArchive?: ExternalArchiveLocator;
}

export interface PersistedTerminalTab {
  kind: 'terminal';
  id: string;
  title: string;
  agentId: string | null;
  /** live session 引用（对应 `TerminalTabData.ptySessionId`）。 */
  sessionId?: string;
}

export interface PersistedAgentChatTab {
  kind: 'agent-chat';
  id: string;
  title: string;
  agentId?: string;
  modelId?: string;
  /** live session 引用（对应 `AgentChatTabData.sessionId`）。 */
  sessionId?: string;
  /** 持久来源（`conversationId`）：会话结束后仍能认出它来自哪条历史会话。 */
  conversationId?: string;
}

export interface PersistedConversationTab {
  kind: 'conversation';
  id: string;
  title: string;
  conversationId: string;
  agentId?: string;
}

export interface PersistedBrowserTab {
  kind: 'browser';
  id: string;
  title: string;
  url: string;
  favicon?: string;
}

export interface PersistedDiffTab {
  kind: 'diff';
  id: string;
  title: string;
  filePath: string;
  fileName: string;
  revision: DiffRevision;
  /**
   * **不持久化**合并 diff 的 `combined` / `combinedFiles`：文件清单体积不可控，
   * 且恢复后组件会自己重新拉取。恢复成单文件 diff 是可接受的降级。
   */
}

export interface PersistedHtmlPreviewTab {
  kind: 'html-preview';
  id: string;
  title: string;
  filePath: string;
  fileName: string;
}

export interface PersistedPrDetailTab {
  kind: 'prDetail';
  id: string;
  title: string;
  prNumber: number;
  prTitle: string;
  prState: string;
  prAuthor: string;
  prCreatedAt: string;
  prUrl: string;
  prHeadRef: string;
  prBaseRef: string;
}

export interface PersistedTeamBoardTab {
  kind: 'team-board';
  id: string;
  title: string;
  teamId: string;
  teamName: string;
  view: 'board' | 'flow';
}

export interface PersistedTeamTaskTab {
  kind: 'team-task';
  id: string;
  title: string;
  teamId: string;
  taskId: string;
  label: string;
}

export type PersistedPageTab =
  | PersistedFileTab
  | PersistedTerminalTab
  | PersistedAgentChatTab
  | PersistedConversationTab
  | PersistedBrowserTab
  | PersistedDiffTab
  | PersistedHtmlPreviewTab
  | PersistedPrDetailTab
  | PersistedTeamBoardTab
  | PersistedTeamTaskTab;

export interface PersistedEditorGroup {
  tabIds: string[];
  activeTabId: string | null;
}

export interface PersistedEditorSplitLayout {
  isSplit: boolean;
  ratio: number;
  activeGroupId: 'left' | 'right';
  groups: { left: PersistedEditorGroup; right: PersistedEditorGroup };
  docked: { left: PersistedEditorGroup; right: PersistedEditorGroup };
  pinnedTabIds: string[];
  pinnedActiveTabId: string | null;
  pinnedPanelRatio: number;
}

export interface PersistedPageSpace {
  workspace: PersistedWorkspaceRef;
  tabs: PersistedPageTab[];
  layout: PersistedEditorSplitLayout;
}

export interface PersistedOpenPagesSnapshot {
  version: typeof OPEN_PAGES_SNAPSHOT_VERSION;
  appView: AppView;
  spaces: PersistedPageSpace[];
}

// ─── 序列化（运行期 → 快照）────────────────────────────────────────────────

function str(value: unknown, max = MAX_FIELD_LENGTH): string {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) : value;
}

function fileNameOf(path: string): string {
  const name = getFileName(path);
  return name || path;
}

function serializeOrigin(value: FileOrigin | undefined): FileOrigin | undefined {
  if (!value) return undefined;
  return {
    kind: value.kind,
    label: str(value.label),
    rootPath: str(value.rootPath),
  };
}

function serializeArchive(
  value: ExternalArchiveLocator | undefined,
): ExternalArchiveLocator | undefined {
  if (!value) return undefined;
  return { archivePath: str(value.archivePath), entryPath: str(value.entryPath) };
}

function serializeRevision(revision: DiffRevision): DiffRevision {
  switch (revision.type) {
    case 'commit':
      return { type: 'commit', commitHash: str(revision.commitHash) };
    case 'stash':
      return { type: 'stash', selector: str(revision.selector) };
    case 'conflict':
      return { type: 'conflict' };
    default:
      return { type: 'worktree' };
  }
}

/**
 * 单条 tab → 持久化 DTO。返回 `null` 表示这个 kind 不该被恢复。
 *
 * **穷尽 switch**：新增 `TabData` 分支时这里必须显式决定「存什么 / 不存」，
 * 而不是静默落进 `default` 被丢掉。
 */
export function serializePageTab(tab: Tab): PersistedPageTab | null {
  const base = { id: str(tab.id), title: str(tab.title) };
  switch (tab.data.kind) {
    case 'file': {
      const data = tab.data;
      // untitled 没有资源地址、内容也不落盘 ⇒ 恢复出来只会是一个空草稿，
      // 既不能还原用户输入又会让布局多一条噪声。直接不持久化。
      if (data.isUntitled || !data.filePath) return null;
      return {
        ...base,
        kind: 'file',
        filePath: str(data.filePath),
        fileName: str(data.fileName) || fileNameOf(data.filePath),
        ...(data.readOnly ? { readOnly: true } : {}),
        ...(data.origin ? { origin: serializeOrigin(data.origin) } : {}),
        ...(data.virtualUri ? { virtualUri: str(data.virtualUri) } : {}),
        ...(data.externalArchive
          ? { externalArchive: serializeArchive(data.externalArchive) }
          : {}),
      };
    }
    case 'terminal': {
      const data = tab.data;
      return {
        ...base,
        kind: 'terminal',
        agentId: data.agentId ?? null,
        ...(data.ptySessionId ? { sessionId: str(data.ptySessionId) } : {}),
      };
    }
    case 'agent-chat': {
      const data = tab.data;
      return {
        ...base,
        kind: 'agent-chat',
        ...(data.agentId ? { agentId: str(data.agentId) } : {}),
        ...(data.modelId ? { modelId: str(data.modelId) } : {}),
        ...(data.sessionId ? { sessionId: str(data.sessionId) } : {}),
        ...(data.conversationId ? { conversationId: str(data.conversationId) } : {}),
      };
    }
    case 'conversation': {
      const data = tab.data;
      return {
        ...base,
        kind: 'conversation',
        conversationId: str(data.conversationId),
        ...(data.agentId ? { agentId: str(data.agentId) } : {}),
      };
    }
    case 'browser': {
      const data = tab.data;
      return {
        ...base,
        kind: 'browser',
        url: str(data.url),
        ...(data.favicon ? { favicon: str(data.favicon) } : {}),
      };
    }
    case 'diff': {
      const data = tab.data;
      return {
        ...base,
        kind: 'diff',
        filePath: str(data.filePath),
        fileName: str(data.fileName) || fileNameOf(data.filePath),
        revision: serializeRevision(data.diffSource.revision),
      };
    }
    case 'html-preview': {
      const data = tab.data;
      return {
        ...base,
        kind: 'html-preview',
        filePath: str(data.filePath),
        fileName: str(data.fileName) || fileNameOf(data.filePath),
      };
    }
    case 'prDetail': {
      const data = tab.data;
      return {
        ...base,
        kind: 'prDetail',
        prNumber: Number.isFinite(data.prNumber) ? data.prNumber : 0,
        prTitle: str(data.prTitle),
        prState: str(data.prState),
        prAuthor: str(data.prAuthor),
        prCreatedAt: str(data.prCreatedAt),
        prUrl: str(data.prUrl),
        prHeadRef: str(data.prHeadRef),
        prBaseRef: str(data.prBaseRef),
      };
    }
    case 'team-board': {
      const data = tab.data;
      return {
        ...base,
        kind: 'team-board',
        teamId: str(data.teamId),
        teamName: str(data.teamName),
        view: data.view === 'flow' ? 'flow' : 'board',
      };
    }
    case 'team-task': {
      const data = tab.data;
      return {
        ...base,
        kind: 'team-task',
        teamId: str(data.teamId),
        taskId: str(data.taskId),
        label: str(data.label),
      };
    }
    default:
      return null;
  }
}

function serializeGroup(group: EditorSplitLayout['groups']['left']): PersistedEditorGroup {
  return {
    tabIds: group.tabIds.map((id) => str(id)),
    activeTabId: group.activeTabId ? str(group.activeTabId) : null,
  };
}

export function serializeLayout(layout: EditorSplitLayout): PersistedEditorSplitLayout {
  return {
    isSplit: layout.isSplit,
    ratio: Number.isFinite(layout.ratio) ? layout.ratio : 0.5,
    activeGroupId: layout.activeGroupId === 'right' ? 'right' : 'left',
    groups: {
      left: serializeGroup(layout.groups.left),
      right: serializeGroup(layout.groups.right),
    },
    docked: {
      left: serializeGroup(layout.docked.left),
      right: serializeGroup(layout.docked.right),
    },
    pinnedTabIds: layout.pinnedTabIds.map((id) => str(id)),
    pinnedActiveTabId: layout.pinnedActiveTabId ? str(layout.pinnedActiveTabId) : null,
    pinnedPanelRatio: Number.isFinite(layout.pinnedPanelRatio) ? layout.pinnedPanelRatio : 0.35,
  };
}

export interface OpenPagesSnapshotSource {
  tabs: Record<string, ProjectTabs>;
  editorLayout: Record<string, EditorSplitLayout>;
  appView: AppView;
}

/**
 * 运行期 store → 快照。跳过空空间、非 workspace 键和超限 tab。
 *
 * **App 空间（设置等）不持久化**：它没有可恢复的项目地址，中心路由已由 `appView` 表达。
 */
export function serializeOpenPagesSnapshot(
  source: OpenPagesSnapshotSource,
): PersistedOpenPagesSnapshot {
  const spaces: PersistedPageSpace[] = [];
  let budget = OPEN_PAGES_MAX_TABS;

  for (const [key, projectTabs] of Object.entries(source.tabs)) {
    if (budget <= 0) break;
    if (projectTabs.tabs.length === 0) continue;
    const workspace = WorkspaceSession.fromKey(key);
    if (!workspace) continue;

    const layout = source.editorLayout[key];
    const tabs: PersistedPageTab[] = [];
    for (const tab of projectTabs.tabs) {
      if (budget <= 0) break;
      const persisted = serializePageTab(tab);
      if (!persisted) continue;
      tabs.push(persisted);
      budget -= 1;
    }
    if (tabs.length === 0) continue;

    spaces.push({
      workspace: { projectId: workspace.projectId, worktreePath: workspace.worktreePath },
      tabs,
      // 没有布局记录时按「全部落左组、末条前台」退化 —— 与 `fallbackEditorLayout` 同语义。
      layout: layout
        ? serializeLayout(layout)
        : {
            isSplit: false,
            ratio: 0.5,
            activeGroupId: 'left',
            groups: {
              left: {
                tabIds: tabs.map((tab) => tab.id),
                activeTabId: tabs[tabs.length - 1]?.id ?? null,
              },
              right: { tabIds: [], activeTabId: null },
            },
            docked: {
              left: { tabIds: [], activeTabId: null },
              right: { tabIds: [], activeTabId: null },
            },
            pinnedTabIds: [],
            pinnedActiveTabId: null,
            pinnedPanelRatio: 0.35,
          },
    });
  }

  return {
    version: OPEN_PAGES_SNAPSHOT_VERSION,
    appView: isAppView(source.appView) ? source.appView : 'normal',
    spaces,
  };
}

// ─── 反序列化（快照 → 受控 DTO）────────────────────────────────────────────

type Unknown = Record<string, unknown>;

function isRecord(value: unknown): value is Unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickString(value: unknown, max = MAX_FIELD_LENGTH): string {
  return typeof value === 'string' ? str(value, max) : '';
}

function pickOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? str(value) : undefined;
}

function pickNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function pickBool(value: unknown): boolean {
  return value === true;
}

function pickStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item === '') continue;
    out.push(str(item));
    if (out.length >= MAX_LIST_LENGTH) break;
  }
  return out;
}

function pickGroup(value: unknown): PersistedEditorGroup {
  const record = isRecord(value) ? value : {};
  const tabIds = pickStringList(record.tabIds);
  const activeTabId = pickOptionalString(record.activeTabId);
  return {
    tabIds,
    activeTabId: activeTabId && tabIds.includes(activeTabId) ? activeTabId : null,
  };
}

function pickRevision(value: unknown): DiffRevision {
  if (!isRecord(value)) return { type: 'worktree' };
  switch (value.type) {
    case 'commit':
      return { type: 'commit', commitHash: pickString(value.commitHash) };
    case 'stash':
      return { type: 'stash', selector: pickString(value.selector) };
    case 'conflict':
      return { type: 'conflict' };
    default:
      return { type: 'worktree' };
  }
}

function pickOrigin(value: unknown): FileOrigin | undefined {
  if (!isRecord(value)) return undefined;
  const kind = value.kind;
  if (kind !== 'sdkStdlib' && kind !== 'dependencyCache' && kind !== 'archive') return undefined;
  return {
    kind,
    label: pickString(value.label),
    rootPath: pickString(value.rootPath),
  };
}

function pickArchive(value: unknown): ExternalArchiveLocator | undefined {
  if (!isRecord(value)) return undefined;
  const archivePath = pickOptionalString(value.archivePath);
  const entryPath = pickOptionalString(value.entryPath);
  if (!archivePath || !entryPath) return undefined;
  return { archivePath, entryPath };
}

function pickTab(value: unknown): PersistedPageTab | null {
  if (!isRecord(value)) return null;
  const id = pickOptionalString(value.id);
  if (!id) return null;
  const title = pickString(value.title) || id;
  const base = { id, title };

  switch (value.kind) {
    case 'file': {
      // 没有资源地址的 file tab（untitled）不会被持久化，见到就是损坏输入。
      // 路径字母表由本地 / WSL / SSH 各自决定，这里只做「非空」判断。
      const filePath = pickString(value.filePath);
      if (!filePath) return null;
      const origin = pickOrigin(value.origin);
      const virtualUri = pickOptionalString(value.virtualUri);
      const externalArchive = pickArchive(value.externalArchive);
      return {
        ...base,
        kind: 'file',
        filePath,
        fileName: pickString(value.fileName) || fileNameOf(filePath),
        ...(pickBool(value.readOnly) ? { readOnly: true } : {}),
        ...(origin ? { origin } : {}),
        ...(virtualUri ? { virtualUri } : {}),
        ...(externalArchive ? { externalArchive } : {}),
      };
    }
    case 'terminal': {
      const sessionId = pickOptionalString(value.sessionId);
      return {
        ...base,
        kind: 'terminal',
        agentId: pickOptionalString(value.agentId) ?? null,
        ...(sessionId ? { sessionId } : {}),
      };
    }
    case 'agent-chat': {
      const agentId = pickOptionalString(value.agentId);
      const modelId = pickOptionalString(value.modelId);
      const sessionId = pickOptionalString(value.sessionId);
      const conversationId = pickOptionalString(value.conversationId);
      return {
        ...base,
        kind: 'agent-chat',
        ...(agentId ? { agentId } : {}),
        ...(modelId ? { modelId } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(conversationId ? { conversationId } : {}),
      };
    }
    case 'conversation': {
      const conversationId = pickOptionalString(value.conversationId);
      if (!conversationId) return null;
      const agentId = pickOptionalString(value.agentId);
      return {
        ...base,
        kind: 'conversation',
        conversationId,
        ...(agentId ? { agentId } : {}),
      };
    }
    case 'browser': {
      const favicon = pickOptionalString(value.favicon);
      return {
        ...base,
        kind: 'browser',
        url: pickString(value.url),
        ...(favicon ? { favicon } : {}),
      };
    }
    case 'diff': {
      const filePath = pickString(value.filePath);
      if (!filePath) return null;
      return {
        ...base,
        kind: 'diff',
        filePath,
        fileName: pickString(value.fileName) || fileNameOf(filePath),
        revision: pickRevision(value.revision),
      };
    }
    case 'html-preview': {
      const filePath = pickString(value.filePath);
      if (!filePath) return null;
      return {
        ...base,
        kind: 'html-preview',
        filePath,
        fileName: pickString(value.fileName) || fileNameOf(filePath),
      };
    }
    case 'prDetail': {
      const prNumber = pickNumber(value.prNumber, 0);
      if (prNumber <= 0) return null;
      return {
        ...base,
        kind: 'prDetail',
        prNumber,
        prTitle: pickString(value.prTitle),
        prState: pickString(value.prState),
        prAuthor: pickString(value.prAuthor),
        prCreatedAt: pickString(value.prCreatedAt),
        prUrl: pickString(value.prUrl),
        prHeadRef: pickString(value.prHeadRef),
        prBaseRef: pickString(value.prBaseRef),
      };
    }
    case 'team-board': {
      const teamId = pickOptionalString(value.teamId);
      if (!teamId) return null;
      return {
        ...base,
        kind: 'team-board',
        teamId,
        teamName: pickString(value.teamName),
        view: value.view === 'flow' ? 'flow' : 'board',
      };
    }
    case 'team-task': {
      const teamId = pickOptionalString(value.teamId);
      const taskId = pickOptionalString(value.taskId);
      if (!teamId || !taskId) return null;
      return {
        ...base,
        kind: 'team-task',
        teamId,
        taskId,
        label: pickString(value.label),
      };
    }
    default:
      return null;
  }
}

function pickLayout(value: unknown, fallbackIds: string[]): PersistedEditorSplitLayout {
  const record = isRecord(value) ? value : {};
  const rawGroups = isRecord(record.groups) ? record.groups : {};
  const rawDocked = isRecord(record.docked) ? record.docked : {};

  const left = pickGroup(rawGroups.left);
  const right = pickGroup(rawGroups.right);
  const pinnedTabIds = pickStringList(record.pinnedTabIds);

  // 布局缺失 / 全空时按「全部落左组」退化，保证 tab 一定可达
  // （与 `fallbackEditorLayout` 同语义）。
  const hasAnyPlacement =
    left.tabIds.length > 0 || right.tabIds.length > 0 || pinnedTabIds.length > 0;
  const groups = hasAnyPlacement
    ? { left, right }
    : {
        left: {
          tabIds: fallbackIds,
          activeTabId: fallbackIds[fallbackIds.length - 1] ?? null,
        },
        right: { tabIds: [], activeTabId: null },
      };

  return {
    isSplit: pickBool(record.isSplit),
    ratio: pickNumber(record.ratio, 0.5),
    activeGroupId: record.activeGroupId === 'right' ? 'right' : 'left',
    groups,
    docked: {
      left: pickGroup(rawDocked.left),
      right: pickGroup(rawDocked.right),
    },
    pinnedTabIds,
    pinnedActiveTabId: pickOptionalString(record.pinnedActiveTabId) ?? null,
    pinnedPanelRatio: pickNumber(record.pinnedPanelRatio, 0.35),
  };
}

function pickWorkspace(value: unknown): PersistedWorkspaceRef | null {
  if (!isRecord(value)) return null;
  const projectId = pickOptionalString(value.projectId);
  if (!projectId) return null;
  const worktreePath = pickOptionalString(value.worktreePath) ?? null;
  return { projectId, worktreePath };
}

function pickSpace(value: unknown): PersistedPageSpace | null {
  if (!isRecord(value)) return null;
  const workspace = pickWorkspace(value.workspace);
  if (!workspace) return null;

  const tabs: PersistedPageTab[] = [];
  const seen = new Set<string>();
  const rawTabs = Array.isArray(value.tabs) ? value.tabs : [];
  for (const raw of rawTabs) {
    if (tabs.length >= OPEN_PAGES_MAX_TABS) break;
    const tab = pickTab(raw);
    if (!tab || seen.has(tab.id)) continue;
    seen.add(tab.id);
    tabs.push(tab);
  }
  if (tabs.length === 0) return null;

  return {
    workspace,
    tabs,
    layout: pickLayout(
      value.layout,
      tabs.map((tab) => tab.id),
    ),
  };
}

/**
 * 原始 JSON → 受控快照。**绝不抛异常**：任何形状不符都返回 `null`（调用方按「无记录」处理）。
 */
export function parseOpenPagesSnapshot(
  raw: string | null | undefined,
): PersistedOpenPagesSnapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.version !== OPEN_PAGES_SNAPSHOT_VERSION) return null;

  const spaces: PersistedPageSpace[] = [];
  const rawSpaces = Array.isArray(parsed.spaces) ? parsed.spaces : [];
  for (const rawSpace of rawSpaces) {
    if (spaces.length >= OPEN_PAGES_MAX_TABS) break;
    const space = pickSpace(rawSpace);
    if (space) spaces.push(space);
  }

  return {
    version: OPEN_PAGES_SNAPSHOT_VERSION,
    appView: isAppView(pickString(parsed.appView))
      ? (pickString(parsed.appView) as AppView)
      : 'normal',
    spaces,
  };
}

// ─── storage 边界 ─────────────────────────────────────────────────────────

function storageOrNull(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    // 隐私模式 / 被禁用时取属性本身就抛（见 state-management「机器级呈现偏好」）。
    return null;
  }
}

/** 读取并校验快照；损坏 / 未知版本时清掉键并返回 `null`。 */
export function readOpenPagesSnapshot(): PersistedOpenPagesSnapshot | null {
  const storage = storageOrNull();
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(OPEN_PAGES_STORAGE_KEY);
  } catch {
    return null;
  }
  const snapshot = parseOpenPagesSnapshot(raw);
  if (!snapshot && raw) {
    try {
      storage.removeItem(OPEN_PAGES_STORAGE_KEY);
    } catch {
      /* 清不掉也无所谓：下次读到仍会走「无记录」分支 */
    }
  }
  return snapshot;
}

/** 写入快照。超限 / storage 不可用返回 `false`（调用方保留上一份成功写入的值）。 */
export function writeOpenPagesSnapshot(json: string): boolean {
  if (json.length > OPEN_PAGES_MAX_BYTES) return false;
  const storage = storageOrNull();
  if (!storage) return false;
  try {
    storage.setItem(OPEN_PAGES_STORAGE_KEY, json);
    return true;
  } catch {
    return false;
  }
}

/** 仅供测试：清空快照键。 */
export function clearOpenPagesSnapshot(): void {
  const storage = storageOrNull();
  if (!storage) return;
  try {
    storage.removeItem(OPEN_PAGES_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
