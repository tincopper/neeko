/**
 * Quick Open palette state (Goto File / Recent Files).
 *
 * Tab switching no longer uses a palette: Ctrl+Tab / Ctrl+Shift+Tab perform a
 * direct MRU cycle via `tabCycleStore` (press-to-switch, no overlay).
 */
import { create } from 'zustand';

import { useOverlayStore } from '@/shared/store/overlayStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { FileOrigin } from '@/shared/types';
import { getFileName } from '@/shared/utils/fileTree';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import {
  loadExternalFileIndex,
  loadProjectFileIndex,
  type ExternalFileEntry,
} from '../fileIndexLoader';
import { fuzzyFilter } from '../fuzzy';
import { openExternalReadOnlyFile, openProjectFile } from '../openFile';

import { useRecentFilesStore } from './recentFilesStore';

/** Quick-open palette 浮层 id（z-order 专项）。 */
export const QUICK_OPEN_OVERLAY_ID = 'quick-open';

export type QuickOpenMode = 'gotoFile' | 'recentFiles';

export interface QuickOpenItem {
  id: string;
  label: string;
  description?: string;
  /** File path to open. */
  payload: string;
  /** `external` = 外部根文件（只读打开并携带 origin）；缺省 = 项目内文件。 */
  kind?: 'project' | 'external';
  /** 外部条目的来源标识（仅 kind === 'external' 时有）。 */
  origin?: FileOrigin;
}

interface QuickOpenState {
  open: boolean;
  mode: QuickOpenMode;
  query: string;
  selectedIndex: number;
  /** Flattened project files (cached per open of gotoFile). */
  fileIndex: string[];
  /** 外部根文件懒索引（按项目缓存；切项目时清空）。 */
  externalFiles: ExternalFileEntry[];
  externalFilesProjectId: ProjectId | null;
  loading: boolean;
  items: QuickOpenItem[];

  openPalette: (mode: QuickOpenMode) => void;
  closePalette: () => void;
  setQuery: (q: string) => void;
  moveSelection: (delta: number) => void;
  setSelectedIndex: (index: number) => void;
  confirm: () => Promise<void>;
}

function projectPathOf(projectId: ProjectId): string {
  return useProjectStore.getState().projects.find((p) => p.id === projectId)?.path ?? '';
}

function buildFileItems(paths: string[], query: string): QuickOpenItem[] {
  const filtered = fuzzyFilter(paths, query, (p) => p, 80);
  return filtered.map((p) => {
    const base = p.split('/').pop() ?? p;
    return {
      id: `file:${p}`,
      label: base,
      description: p,
      payload: p,
      kind: 'project' as const,
    };
  });
}

function buildExternalItems(entries: ExternalFileEntry[], query: string): QuickOpenItem[] {
  const filtered = fuzzyFilter(entries, query, (e) => e.path, 80);
  return filtered.map((e) => ({
    id: `ext:${e.path}`,
    label: getFileName(e.path),
    description: `${e.label} · ${e.path}`,
    payload: e.path,
    kind: 'external' as const,
    origin: { kind: e.kind, label: e.label, rootPath: e.rootPath },
  }));
}

function buildRecentItems(projectId: ProjectId, query: string): QuickOpenItem[] {
  const recent = useRecentFilesStore.getState().list(projectId);
  const paths = recent.map((r) => r.filePath);
  const filtered = fuzzyFilter(paths, query, (p) => p, 50);
  return filtered.map((p) => {
    const base = p.split('/').pop() ?? p;
    return {
      id: `recent:${p}`,
      label: base,
      description: p,
      payload: p,
    };
  });
}

function recomputeItems(
  mode: QuickOpenMode,
  query: string,
  fileIndex: string[],
  externalFiles: ExternalFileEntry[],
  projectId: ProjectId | null,
): QuickOpenItem[] {
  if (!projectId) return [];
  switch (mode) {
    case 'gotoFile':
      // 项目文件恒在前、外部在后（GoLand 原则）；同组内沿用既有 fuzzy 排序。
      return [...buildFileItems(fileIndex, query), ...buildExternalItems(externalFiles, query)];
    case 'recentFiles':
      return buildRecentItems(projectId, query);
  }
}

export const useQuickOpenStore = create<QuickOpenState>((set, get) => ({
  open: false,
  mode: 'gotoFile',
  query: '',
  selectedIndex: 0,
  fileIndex: [],
  externalFiles: [],
  externalFilesProjectId: null,
  loading: false,
  items: [],

  openPalette: (mode) => {
    const projectId = useProjectStore.getState().activeProjectId;
    const fileIndex = get().fileIndex;
    const externalFiles = get().externalFilesProjectId === projectId ? get().externalFiles : [];
    const items = recomputeItems(mode, '', fileIndex, externalFiles, projectId);
    // 浮层上报：palette 打开期间隐藏内容区 Browser webview（z-order 专项）
    useOverlayStore.getState().setOverlayOpen(QUICK_OPEN_OVERLAY_ID, true);
    set({
      open: true,
      mode,
      query: '',
      selectedIndex: 0,
      items,
      externalFiles,
      externalFilesProjectId: projectId,
      loading: mode === 'gotoFile',
    });

    if (mode === 'gotoFile' && projectId) {
      // parity: 每次打开 Quick Open 重新读取一份新鲜索引（共享 loader 缓存按 key 去重并发）。
      void loadProjectFileIndex(projectId, { refresh: true }).then((idx) => {
        if (!get().open || get().mode !== 'gotoFile') return;
        if (useProjectStore.getState().activeProjectId !== projectId) return;
        const nextItems = recomputeItems(
          'gotoFile',
          get().query,
          idx,
          get().externalFiles,
          projectId,
        );
        set({ fileIndex: idx, items: nextItems, loading: false, selectedIndex: 0 });

        // 外部根懒索引：项目索引就绪后异步加载（失败静默降级为只有项目文件）。
        const projectPath = projectPathOf(projectId);
        if (!projectPath) return;
        void loadExternalFileIndex(projectId, projectPath, idx).then((external) => {
          if (!get().open || get().mode !== 'gotoFile') return;
          if (useProjectStore.getState().activeProjectId !== projectId) return;
          set({
            externalFiles: external,
            externalFilesProjectId: projectId,
            items: recomputeItems('gotoFile', get().query, get().fileIndex, external, projectId),
          });
        });
      });
    } else {
      set({ loading: false });
    }
  },

  closePalette: () => {
    useOverlayStore.getState().setOverlayOpen(QUICK_OPEN_OVERLAY_ID, false);
    set({ open: false, query: '', selectedIndex: 0, loading: false });
  },

  setQuery: (q) => {
    const projectId = useProjectStore.getState().activeProjectId;
    const { mode, fileIndex, externalFiles } = get();
    const items = recomputeItems(mode, q, fileIndex, externalFiles, projectId);
    set({ query: q, items, selectedIndex: 0 });
  },

  moveSelection: (delta) => {
    const { items, selectedIndex } = get();
    if (items.length === 0) return;
    const next = (selectedIndex + delta + items.length) % items.length;
    set({ selectedIndex: next });
  },

  // 鼠标悬停 / 点击选中：与 moveSelection 同一份 selectedIndex（单一事实源）。
  setSelectedIndex: (index) => {
    set({ selectedIndex: index });
  },

  confirm: async () => {
    const { items, selectedIndex } = get();
    const item = items[selectedIndex];
    if (!item) {
      get().closePalette();
      return;
    }
    const projectId = useProjectStore.getState().activeProjectId;
    if (!projectId) {
      get().closePalette();
      return;
    }

    get().closePalette();
    try {
      if (item.kind === 'external') {
        await openExternalReadOnlyFile({
          projectId,
          filePath: item.payload,
          origin: item.origin,
        });
      } else {
        await openProjectFile({ projectId, filePath: item.payload });
      }
    } catch (e) {
      console.error('[quick-open] open failed', e);
    }
  },
}));

/** Label for palette header. */
export function quickOpenTitle(mode: QuickOpenMode): string {
  switch (mode) {
    case 'gotoFile':
      return 'Go to File';
    case 'recentFiles':
      return 'Recent Files';
  }
}
