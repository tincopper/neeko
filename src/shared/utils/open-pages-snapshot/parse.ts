/**
 * 反序列化：原始 JSON → 受控快照 DTO（校验与边界收敛）。
 */
import { isAppView } from '@/shared/store/appViewStore';
import type { ExternalArchiveLocator, FileOrigin } from '@/shared/types/file';
import type { DiffRevision } from '@/shared/types/git';

import {
  MAX_FIELD_LENGTH,
  MAX_LIST_LENGTH,
  OPEN_PAGES_MAX_TABS,
  OPEN_PAGES_SNAPSHOT_VERSION,
} from './constants';
import { fallbackPersistedGroup } from './layout';
import { fileNameOf, str } from './primitives';
import type {
  PersistedEditorGroup,
  PersistedEditorSplitLayout,
  PersistedOpenPagesSnapshot,
  PersistedPageSpace,
  PersistedPageTab,
  PersistedWorkspaceRef,
} from './types';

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

  // 布局缺失 / 全空时按「全部落左组」退化，保证 tab 一定可达。
  const hasAnyPlacement =
    left.tabIds.length > 0 || right.tabIds.length > 0 || pinnedTabIds.length > 0;
  const groups = hasAnyPlacement ? { left, right } : fallbackPersistedGroup(fallbackIds);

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

  const appView = pickString(parsed.appView);
  return {
    version: OPEN_PAGES_SNAPSHOT_VERSION,
    appView: isAppView(appView) ? appView : 'normal',
    spaces,
  };
}
