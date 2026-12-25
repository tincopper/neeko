import { readFileContent } from '@/features/file/api/fileApi';
import { recreateSessionTab } from '@/features/live-sessions';
import { useEditorStore } from '@/shared/store/editorStore';
import type { Tab } from '@/shared/types';
import type { SessionView } from '@/shared/types/liveSessions';
import type {
  PersistedAgentChatTab,
  PersistedBrowserTab,
  PersistedConversationTab,
  PersistedDiffTab,
  PersistedFileTab,
  PersistedHtmlPreviewTab,
  PersistedPageTab,
  PersistedPrDetailTab,
  PersistedTeamBoardTab,
  PersistedTeamTaskTab,
  PersistedTerminalTab,
} from '@/shared/utils/openPagesSnapshot';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

/**
 * 单条 tab 的重建（重启恢复的**执行侧**）。
 *
 * 判据在 `restoreSnapshot.ts`（哪个空间要恢复、要不要跳过），这里只回答「这一条怎么建」。
 * 分工的理由：tab 的 kind 分支会持续增加，而空间的循环与布局映射基本不变 ——
 * 混在一个文件里会让「加一种 tab」和「改恢复时序」互相牵连。
 *
 * # 快照只提供意图
 *
 * - 文件 / HTML 预览按地址重新读盘，读不到就跳过（内容永远取当前磁盘版本）；
 * - 终端 / Agent Chat 只在 live 快照里找到**同 kind、同单元**的会话才交给
 *   `recreateSessionTab`（与侧栏点击同一条实现，不在这里另造恢复载荷）；
 * - 其余只恢复地址，内容由各自组件自己拉（红线 4：大载荷不进 JSON）。
 */

function addTab(tab: Tab): string {
  useEditorStore.getState().addTab(tab);
  return tab.id;
}

/** 终端 / Agent Chat：按会话 id + kind + 单元在 live 快照里定位同一条会话。 */
function findLiveSession(
  persisted: PersistedTerminalTab | PersistedAgentChatTab,
  workspace: WorkspaceSession,
  sessions: readonly SessionView[],
): SessionView | null {
  const sessionId = persisted.sessionId;
  if (!sessionId) return null;
  const kind = persisted.kind === 'terminal' ? 'terminal' : 'chat';
  return (
    sessions.find(
      (session) =>
        session.sessionId === sessionId &&
        session.kind === kind &&
        session.workspaceKey === workspace.key,
    ) ?? null
  );
}

async function restoreFileTab(
  persisted: PersistedFileTab,
  workspace: WorkspaceSession,
): Promise<string | null> {
  try {
    const content = await readFileContent(workspace, persisted.filePath);
    return addTab({
      id: persisted.id,
      scope: { kind: 'workspace', session: workspace },
      title: persisted.fileName,
      data: {
        kind: 'file',
        filePath: persisted.filePath,
        fileName: persisted.fileName,
        content,
        // 内容取当前磁盘版本 ⇒ 打开即基线，不制造「幽灵脏文件」。
        isDirty: false,
        ...(persisted.readOnly ? { readOnly: true } : {}),
        ...(persisted.origin ? { origin: persisted.origin } : {}),
        ...(persisted.virtualUri ? { virtualUri: persisted.virtualUri } : {}),
        ...(persisted.externalArchive ? { externalArchive: persisted.externalArchive } : {}),
      },
    });
  } catch {
    // 文件已被删除 / 不可读：跳过这一条，其余照常恢复。
    return null;
  }
}

async function restoreHtmlPreviewTab(
  persisted: PersistedHtmlPreviewTab,
  workspace: WorkspaceSession,
): Promise<string | null> {
  try {
    // 只做可读性校验（内容由 HtmlPreview 自己再读一次，避免在这里维护第二份渲染状态）。
    await readFileContent(workspace, persisted.filePath);
  } catch {
    return null;
  }
  return addTab({
    id: persisted.id,
    scope: { kind: 'workspace', session: workspace },
    title: persisted.fileName,
    data: {
      kind: 'html-preview',
      filePath: persisted.filePath,
      fileName: persisted.fileName,
    },
  });
}

/** 纯地址型 tab：不需要任何 IO，直接按快照重建。 */
function buildAddressTab(persisted: PersistedPageTab, workspace: WorkspaceSession): Tab | null {
  const base = {
    scope: { kind: 'workspace' as const, session: workspace },
    id: persisted.id,
    title: persisted.title,
  };

  switch (persisted.kind) {
    case 'browser': {
      const data: PersistedBrowserTab = persisted;
      return {
        ...base,
        data: {
          kind: 'browser',
          url: data.url,
          ...(data.favicon ? { favicon: data.favicon } : {}),
        },
      };
    }
    case 'diff': {
      const data: PersistedDiffTab = persisted;
      return {
        ...base,
        data: {
          kind: 'diff',
          filePath: data.filePath,
          fileName: data.fileName,
          diffSource: { workspace, revision: data.revision },
        },
      };
    }
    case 'conversation': {
      const data: PersistedConversationTab = persisted;
      return {
        ...base,
        data: {
          kind: 'conversation',
          conversationId: data.conversationId,
          ...(data.agentId ? { agentId: data.agentId } : {}),
        },
      };
    }
    case 'prDetail': {
      const data: PersistedPrDetailTab = persisted;
      return {
        ...base,
        data: {
          kind: 'prDetail',
          projectId: workspace.projectId,
          prNumber: data.prNumber,
          prTitle: data.prTitle,
          prState: data.prState,
          prBody: null,
          prAuthor: data.prAuthor,
          prCreatedAt: data.prCreatedAt,
          prUrl: data.prUrl,
          prHeadRef: data.prHeadRef,
          prBaseRef: data.prBaseRef,
        },
      };
    }
    case 'team-board': {
      const data: PersistedTeamBoardTab = persisted;
      return {
        ...base,
        data: {
          kind: 'team-board',
          teamId: data.teamId,
          teamName: data.teamName,
          view: data.view,
        },
      };
    }
    case 'team-task': {
      const data: PersistedTeamTaskTab = persisted;
      return {
        ...base,
        data: {
          kind: 'team-task',
          teamId: data.teamId,
          taskId: data.taskId,
          label: data.label,
        },
      };
    }
    default:
      // file / terminal / agent-chat / html-preview 走各自的恢复路径。
      return null;
  }
}

/**
 * 恢复一条 tab，返回**实际建出来的** tab id（失败 / 跳过为 `null`）。
 *
 * 终端与 Agent Chat 由 `recreateSessionTab` 铸造新 id，因此返回值必须交给调用方做 id 映射。
 */
export async function restoreTab(
  persisted: PersistedPageTab,
  workspace: WorkspaceSession,
  sessions: readonly SessionView[],
): Promise<string | null> {
  if (persisted.kind === 'terminal' || persisted.kind === 'agent-chat') {
    const liveSession = findLiveSession(persisted, workspace, sessions);
    if (!liveSession) return null;
    try {
      return await recreateSessionTab(liveSession, workspace);
    } catch {
      return null;
    }
  }
  if (persisted.kind === 'file') return restoreFileTab(persisted, workspace);
  if (persisted.kind === 'html-preview') return restoreHtmlPreviewTab(persisted, workspace);

  const tab = buildAddressTab(persisted, workspace);
  if (!tab) return null;
  return addTab(tab);
}
