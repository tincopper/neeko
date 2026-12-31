/**
 * 序列化：运行期 store → 持久化快照（tab → persisted DTO）。
 */
import { isAppView } from '@/shared/store/appViewStore';
import type { EditorSplitLayout, Tab } from '@/shared/types';
import type { ExternalArchiveLocator, FileOrigin } from '@/shared/types/file';
import type { DiffRevision } from '@/shared/types/git';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { OPEN_PAGES_MAX_TABS, OPEN_PAGES_SNAPSHOT_VERSION } from './constants';
import { fallbackPersistedLayout } from './layout';
import { fileNameOf, str } from './primitives';
import type {
  OpenPagesSnapshotSource,
  PersistedEditorGroup,
  PersistedEditorSplitLayout,
  PersistedOpenPagesSnapshot,
  PersistedPageSpace,
  PersistedPageTab,
} from './types';

// ─── 序列化（运行期 → 快照）────────────────────────────────────────────────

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
      // 没有布局记录时按「全部落左组、末条前台」退化。
      layout: layout ? serializeLayout(layout) : fallbackPersistedLayout(tabs.map((tab) => tab.id)),
    });
  }

  return {
    version: OPEN_PAGES_SNAPSHOT_VERSION,
    appView: isAppView(source.appView) ? source.appView : 'normal',
    spaces,
  };
}
