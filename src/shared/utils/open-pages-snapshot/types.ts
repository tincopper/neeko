/**
 * open pages 快照的持久化 DTO（磁盘契约）。
 */
import type { AppView } from '@/shared/store/appViewStore';
import type { EditorSplitLayout, ProjectTabs } from '@/shared/types';
import type { ExternalArchiveLocator, FileOrigin } from '@/shared/types/file';
import type { DiffRevision } from '@/shared/types/git';

import type { OPEN_PAGES_SNAPSHOT_VERSION } from './constants';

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

export interface OpenPagesSnapshotSource {
  tabs: Record<string, ProjectTabs>;
  editorLayout: Record<string, EditorSplitLayout>;
  appView: AppView;
}
