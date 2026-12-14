/**
 * App-facing navigation history (Back / Forward).
 * Restores tabs via editor store + navigateGoal (用户意图导航目标).
 */
import { create } from 'zustand';

// eslint-disable-next-line import/no-restricted-paths -- navigationHistoryStore reads files via file API (inherent dependency)
import { readFileContent } from '@/features/file/api/fileApi';
import { useEditorStore } from '@/shared/store/editorStore';
import { selectActiveTab } from '@/shared/store/editorTabSelectors';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceKeyOf } from '@/shared/store/workspaceStore';
import type { Tab } from '@/shared/types';
import { preloadLanguageExtension } from '@/shared/utils/codemirror';
import { createFileTabId, findFileTabByPath } from '@/shared/utils/fileTabIdentity';
import { getFileName } from '@/shared/utils/fileTree';

import { createNavigationHistory, type NavLocation } from './navigationHistory';

const history = createNavigationHistory(100);

/** Suppress recording while applying a history jump. */
let suppressRecord = false;

interface NavHistoryState {
  canBack: boolean;
  canForward: boolean;
  /** Record a visited location (no-op during history restore). */
  record: (loc: NavLocation) => void;
  /** Capture current editor caret and record it. */
  recordCurrent: () => void;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  clear: () => void;
}

function syncFlags(set: (p: Partial<NavHistoryState>) => void) {
  set({
    canBack: history.canBack(),
    canForward: history.canForward(),
  });
}

/** Best-effort current file + caret as a history entry. */
export function captureCurrentNavLocation(): NavLocation | null {
  const proj = useProjectStore.getState();
  const editor = useEditorStore.getState();
  const projectId = proj.activeProjectId;
  if (!projectId) return null;

  // 激活 key 唯一派生点（不在消费侧重算 WorkspaceSession 组合）
  const tabKey = activeWorkspaceKeyOf(projectId);
  if (!tabKey) return null;

  // 前台 tab 由布局派生（`selectActiveTab`：激活编辑器组的激活 tab）；
  // 不再读已删除的 `tabs[tabKey].activeTabId`（那个空间级投影曾随分屏/换 pane 与布局分叉）。
  const tab = selectActiveTab(editor, tabKey);
  if (!tab || tab.data.kind !== 'file' || tab.scope.kind !== 'workspace') return null;

  const cursor = editor.cursorPosition;
  return {
    projectId,
    tabKey,
    filePath: tab.data.filePath,
    // workspace 改从 tab.scope 投影（FileTabData.workspace 已上提）
    workspace: tab.scope.session,
    line: Math.max(1, cursor?.line ?? 1),
    column: Math.max(0, cursor?.col ?? 0),
  };
}

async function restoreLocation(loc: NavLocation): Promise<void> {
  const store = useEditorStore.getState();
  // 历史条目存的是 filePath（资源地址），tab 身份要按 FileRef 重新解析：
  // 期间可能已重命名 / 重启过，路径编码的 id 不再是身份。
  const projectPath =
    useProjectStore.getState().projects.find((p) => p.id === loc.projectId)?.path ?? '';
  const root = loc.workspace.worktreePath ?? projectPath;
  const space = store.tabs[loc.tabKey];
  const existing = space ? findFileTabByPath(space.tabs, root, loc.filePath) : undefined;
  const tabId = existing?.id ?? createFileTabId();

  const goalSeq = store.setNavigateGoal({
    tabKey: loc.tabKey,
    tabId,
    line: loc.line,
    col: loc.column,
  });

  if (existing) {
    store.activateTab(loc.tabKey, tabId);
    return;
  }

  // Open file tab then activate (goal redeemed by useNavigateGoal once the view is ready).
  preloadLanguageExtension(loc.filePath);
  try {
    const content = await readFileContent(loc.workspace, loc.filePath);
    const newTab: Tab = {
      id: tabId,
      scope: { kind: 'workspace', session: loc.workspace },
      title: getFileName(loc.filePath),
      data: {
        kind: 'file',
        filePath: loc.filePath,
        fileName: getFileName(loc.filePath),
        content,
        isDirty: false,
      },
    };
    store.addTab(newTab);
  } catch (e) {
    console.error('[nav-history] Failed to open', loc.filePath, e);
    store.clearNavigateGoal(goalSeq);
  }
}

/**
 * Call before leaving a location for a jump (e.g. go-to-definition).
 * Records `from` then the destination after navigation is requested.
 */
export function recordNavigationJump(from: NavLocation | null, to: NavLocation): void {
  if (suppressRecord) return;
  if (from) history.push(from);
  history.push(to);
  useNavHistoryStore.setState({
    canBack: history.canBack(),
    canForward: history.canForward(),
  });
}

export const useNavHistoryStore = create<NavHistoryState>((set) => ({
  canBack: false,
  canForward: false,

  record: (loc) => {
    if (suppressRecord) return;
    history.push(loc);
    syncFlags(set);
  },

  recordCurrent: () => {
    if (suppressRecord) return;
    const cur = captureCurrentNavLocation();
    if (cur) {
      history.push(cur);
      syncFlags(set);
    }
  },

  goBack: async () => {
    // Ensure current position is on the stack tip before leaving (if user moved caret).
    if (!suppressRecord) {
      const cur = captureCurrentNavLocation();
      const tip = history.current();
      if (cur && tip && !sameTipCareless(tip, cur)) {
        // Update tip caret if same file, else push
        history.replaceTip(cur);
      } else if (cur && !tip) {
        history.push(cur);
      }
    }
    const loc = history.back();
    syncFlags(set);
    if (!loc) return;
    suppressRecord = true;
    try {
      await restoreLocation(loc);
    } finally {
      suppressRecord = false;
      syncFlags(set);
    }
  },

  goForward: async () => {
    const loc = history.forward();
    syncFlags(set);
    if (!loc) return;
    suppressRecord = true;
    try {
      await restoreLocation(loc);
    } finally {
      suppressRecord = false;
      syncFlags(set);
    }
  },

  clear: () => {
    history.clear();
    syncFlags(set);
  },
}));

function sameTipCareless(a: NavLocation, b: NavLocation): boolean {
  return (
    a.projectId === b.projectId &&
    a.tabKey === b.tabKey &&
    a.filePath === b.filePath &&
    a.line === b.line &&
    a.column === b.column
  );
}
