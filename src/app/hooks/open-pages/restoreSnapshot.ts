import { appViewKey } from '@/shared/dock';
import { useAppViewStore, type AppView } from '@/shared/store/appViewStore';
import { useDockStore } from '@/shared/store/dockStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { EditorSplitLayout, Project } from '@/shared/types';
import type { SessionView } from '@/shared/types/liveSessions';
import type {
  PersistedEditorSplitLayout,
  PersistedOpenPagesSnapshot,
} from '@/shared/utils/openPagesSnapshot';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { restoreTab } from './restoreTabs';

/**
 * 快照 → store 的**编排**：哪些空间要恢复、布局怎么映射、中心页怎么切。
 *
 * 与 `restoreTabs.ts` 的分工见那里。本文件不碰任何 tab kind 的细节。
 */

/**
 * 该 worktree 单元是否还存在。
 *
 * 清单（`git_info.worktrees`）**尚未加载**时宽松放行：此时无法判断它是否被删，
 * 丢弃会让「重启后页面全没了」在慢机器上变成常态。只有拿到权威清单且里面没有它，
 * 才判定该单元已消失。
 */
export function isWorkspaceStillPresent(project: Project, session: WorkspaceSession): boolean {
  if (!session.worktreePath) return true;
  const gitInfo = project.git_info;
  if (!gitInfo) return false; // 非 git 项目不可能有 linked worktree
  const worktrees = gitInfo.worktrees ?? [];
  if (worktrees.length === 0) return true;
  return worktrees.some((worktree) => worktree.path === session.worktreePath);
}

/** 快照布局 → 运行期布局：按「持久化 id → 实际 id」映射，并丢掉没恢复成功的条目。 */
export function mapLayout(
  layout: PersistedEditorSplitLayout,
  idMap: ReadonlyMap<string, string>,
): EditorSplitLayout {
  const mapIds = (ids: readonly string[]): string[] => {
    const out: string[] = [];
    for (const id of ids) {
      const mapped = idMap.get(id);
      if (mapped) out.push(mapped);
    }
    return out;
  };
  const mapActive = (id: string | null): string | null => (id ? (idMap.get(id) ?? null) : null);

  return {
    isSplit: layout.isSplit,
    ratio: layout.ratio,
    activeGroupId: layout.activeGroupId,
    groups: {
      left: {
        tabIds: mapIds(layout.groups.left.tabIds),
        activeTabId: mapActive(layout.groups.left.activeTabId),
      },
      right: {
        tabIds: mapIds(layout.groups.right.tabIds),
        activeTabId: mapActive(layout.groups.right.activeTabId),
      },
    },
    docked: {
      left: {
        tabIds: mapIds(layout.docked.left.tabIds),
        activeTabId: mapActive(layout.docked.left.activeTabId),
      },
      right: {
        tabIds: mapIds(layout.docked.right.tabIds),
        activeTabId: mapActive(layout.docked.right.activeTabId),
      },
    },
    pinnedTabIds: mapIds(layout.pinnedTabIds),
    pinnedActiveTabId: mapActive(layout.pinnedActiveTabId),
    pinnedPanelRatio: layout.pinnedPanelRatio,
  };
}

/**
 * 中心页恢复走**既有写入方**（禁止绕过）。
 *
 * `library` / `tasks` 是「中心独占视图」，进入/退出还要收放左栏（`enterCenterView` /
 * `exitCenterView`）。直接 `setAppView` 会留下一份「Library 铺满、左栏还展开」的不一致快照，
 * 所以这里复用 `dockStore.toggleView` —— 与 DockBar 图标、快捷键同一条路径。
 */
export function applyAppView(view: AppView): void {
  const appViewStore = useAppViewStore.getState();
  const current = appViewStore.appView;
  if (current === view) return;

  if (view === 'settings') {
    appViewStore.setAppView('settings');
    return;
  }
  if (view === 'normal') {
    if (current === 'settings') appViewStore.setAppView('normal');
    else useDockStore.getState().toggleView(appViewKey(current));
    return;
  }
  useDockStore.getState().toggleView(appViewKey(view));
}

/**
 * 恢复全部空间与中心页。**逐项隔离**：任何一条 tab / 空间失败都不影响其它。
 */
export async function restoreSnapshot(
  snapshot: PersistedOpenPagesSnapshot,
  sessions: readonly SessionView[],
): Promise<void> {
  const projectsById = new Map<string, Project>(
    useProjectStore.getState().projects.map((project) => [project.id, project]),
  );

  const idMaps = new Map<string, Map<string, string>>();

  for (const space of snapshot.spaces) {
    const project = projectsById.get(space.workspace.projectId);
    if (!project) continue;
    const workspace = WorkspaceSession.of(space.workspace.projectId, space.workspace.worktreePath);
    if (!isWorkspaceStillPresent(project, workspace)) continue;

    const idMap = new Map<string, string>();
    // 并行读取（每条一个 IPC）；`addTab` 是同步写，顺序由布局恢复决定而非完成顺序。
    const results = await Promise.allSettled(
      space.tabs.map((persisted) => restoreTab(persisted, workspace, sessions)),
    );
    results.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value) {
        idMap.set(space.tabs[index].id, result.value);
      }
    });
    if (idMap.size === 0) continue;
    idMaps.set(workspace.key, idMap);
  }

  // 布局必须在**全部 tab 建完之后**写：`restoreLayout` 只接受注册表里存活的 id。
  for (const space of snapshot.spaces) {
    const workspace = WorkspaceSession.of(space.workspace.projectId, space.workspace.worktreePath);
    const idMap = idMaps.get(workspace.key);
    if (!idMap) continue;
    useEditorStore.getState().restoreLayout(workspace.key, mapLayout(space.layout, idMap));
  }

  applyAppView(snapshot.appView);
}
