/**
 * Structure popup + Find Usages result list + Implementations (IDEA-like).
 */
import { create } from 'zustand';

import {
  loadDefinitionTargetContent,
  showNavigationFailure,
} from '@/features/lsp/api/definitionTarget';
import { fromFileUri } from '@/features/lsp/api/languageMap';
import { lspRequest } from '@/features/lsp/api/lspApi';
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';
import type { HierarchyRole, HierarchyTarget, LspLocation } from '@/features/lsp/types';
import { fuzzyFilter, openExternalReadOnlyFile, openProjectFile } from '@/features/quick-open';
import { useProjectStore } from '@/shared/store/projectStore';
import { relativeToRootOrNull } from '@/shared/utils/fileRef';
import { isJdtUri, jdtDisplayPath } from '@/shared/utils/jdt';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { flattenDocumentSymbols, symbolKindLabel, type FlatSymbol } from '../documentSymbols';

export type SymbolNavMode = 'structure' | 'findUsages' | 'implementations';

export interface SymbolNavItem {
  id: string;
  label: string;
  description: string;
  filePath: string;
  /** 1-based（展示与 `openProjectFile` 同一坐标）。 */
  line: number;
  /** 0-based（LSP 坐标）。 */
  column: number;
  depth: number;
  /**
   * implementations 模式：原始语义目标（0-based 行号 + uri）。
   * 由调用方注入的 `navigateTarget` 消费 —— 目标可能是项目外只读文件 / `jdt://` 虚拟文档，
   * `openProjectFile` 的读盘路径不适用。
   */
  target?: HierarchyTarget;
  /** findUsages 模式：原始 LSP 引用位置（uri / 行列的唯一来源，外部目标由导航端口消费）。 */
  location?: LspLocation;
}

/** implementations 模式的跳转执行器（编辑器域注入：一律走 `NavigateGoal`）。 */
export type SymbolNavNavigate = (target: HierarchyTarget) => void | Promise<void>;

interface SymbolNavState {
  open: boolean;
  mode: SymbolNavMode;
  title: string;
  query: string;
  loading: boolean;
  allItems: SymbolNavItem[];
  items: SymbolNavItem[];
  selectedIndex: number;
  projectId: ProjectId | null;
  /** implementations 模式的跳转执行器（打开时注入，关闭即清空）。 */
  navigateTarget: SymbolNavNavigate | null;
  /** findUsages 模式的跳转执行器（打开时注入，关闭即清空；外部/jdt 目标由 editor 域打开）。 */
  navigateLocation: ((location: LspLocation) => void | Promise<void>) | null;
  /** findUsages 快照的语言（外部读授权按 (project, language) 分桶，打开时需带上）。 */
  languageId: string | null;

  openStructure: (opts: {
    projectId: ProjectId;
    projectPath: string;
    languageId: string;
    uri: string;
    filePath: string;
  }) => void;
  openFindUsages: (opts: {
    projectId: ProjectId;
    locations: LspLocation[];
    symbolHint?: string;
    /** 源语言（外部引用授权分桶键的一部分）。 */
    languageId?: string;
    /** 跳转执行器：项目外 / `jdt://` 目标由 editor 域统一打开（只读 + origin）。 */
    navigate?: (location: LspLocation) => void | Promise<void>;
  }) => void;
  openImplementations: (opts: {
    projectId: ProjectId;
    targets: HierarchyTarget[];
    symbolHint?: string;
    /** `interface` = 当前符号是接口侧（目标为实现），`implementation` = 反向。 */
    role: HierarchyRole;
    navigate: SymbolNavNavigate;
  }) => void;
  setQuery: (q: string) => void;
  moveSelection: (delta: number) => void;
  confirm: () => Promise<void>;
  close: () => void;
}

function structureItems(symbols: FlatSymbol[], filePath: string): SymbolNavItem[] {
  return symbols.map((s, i) => {
    const indent = s.depth > 0 ? `${'  '.repeat(s.depth)}` : '';
    const kind = symbolKindLabel(s.kind);
    const detail = s.detail ? ` · ${s.detail}` : '';
    const container = s.containerName ? ` in ${s.containerName}` : '';
    return {
      id: `sym-${i}-${s.line}-${s.name}`,
      label: `${indent}${s.name}`,
      description: `${kind}${detail}${container} · L${s.line + 1}`,
      filePath,
      line: s.line + 1,
      column: s.character,
      depth: s.depth,
    };
  });
}

function usagesItems(locations: LspLocation[]): SymbolNavItem[] {
  return locations.map((loc, i) => {
    const filePath = isJdtUri(loc.uri) ? jdtDisplayPath(loc.uri) : fromFileUri(loc.uri);
    const base = fileBaseName(filePath);
    const line = loc.range.start.line + 1;
    const col = loc.range.start.character;
    return {
      id: `ref-${i}-${filePath}-${line}-${col}`,
      label: `${base}:${line}:${col + 1}`,
      description: filePath,
      filePath,
      line,
      column: col,
      depth: 0,
      location: loc,
    };
  });
}

/** 路径末段（展示用）；`\` → `/` 的归一与 `check_path_identity_scope` 台账同源。 */
function fileBaseName(filePath: string): string {
  return filePath.replace(/\\/g, '/').split('/').pop() ?? filePath;
}

/**
 * implementations 模式列表项：`文件:行` + 目标行文本（取不到则回退完整路径）。
 *
 * 预览来自语义层（只读已打开编辑器文档）；本模块**不读盘**。
 */
function implementationItems(targets: HierarchyTarget[]): SymbolNavItem[] {
  return targets.map((target, i) => {
    const filePath = isJdtUri(target.uri) ? jdtDisplayPath(target.uri) : fromFileUri(target.uri);
    const line = target.line + 1;
    return {
      id: `impl-${i}-${target.uri}-${line}-${target.character}`,
      label: `${fileBaseName(filePath)}:${line}`,
      description: target.preview || filePath,
      filePath,
      line,
      column: target.character,
      depth: 0,
      target,
    };
  });
}

/** 标题按**关系方向**给语义（不猜语法）：正向目标即实现，反向目标即超方法。 */
function implementationsTitle(
  role: HierarchyRole,
  symbolHint: string | undefined,
  count: number,
): string {
  const base = role === 'interface' ? 'Implementations' : 'Super Method';
  return symbolHint ? `${base} of ${symbolHint}` : `${base} (${count})`;
}

function filterItems(all: SymbolNavItem[], query: string): SymbolNavItem[] {
  return fuzzyFilter(all, query, (it) => `${it.label} ${it.description}`, 200);
}

export const useSymbolNavStore = create<SymbolNavState>((set, get) => ({
  open: false,
  mode: 'structure',
  title: 'File Structure',
  query: '',
  loading: false,
  allItems: [],
  items: [],
  selectedIndex: 0,
  projectId: null,
  navigateTarget: null,
  navigateLocation: null,
  languageId: null,

  openStructure: ({ projectId, projectPath, languageId, uri, filePath }) => {
    set({
      open: true,
      mode: 'structure',
      title: 'File Structure',
      query: '',
      loading: true,
      allItems: [],
      items: [],
      selectedIndex: 0,
      projectId,
      navigateTarget: null,
    });

    void (async () => {
      try {
        const raw = await lspRequest(projectPath, languageId, 'textDocument/documentSymbol', {
          textDocument: { uri },
        });
        if (!get().open || get().mode !== 'structure') return;
        const flat = flattenDocumentSymbols(raw);
        const allItems = structureItems(flat, filePath);
        set({
          loading: false,
          allItems,
          items: allItems.slice(0, 200),
          selectedIndex: 0,
        });
      } catch (e) {
        console.error('[LSP] documentSymbol failed:', e);
        if (!get().open) return;
        set({ loading: false, allItems: [], items: [] });
      }
    })();
  },

  openFindUsages: ({ projectId, locations, symbolHint, languageId, navigate }) => {
    const allItems = usagesItems(locations);
    const title = symbolHint ? `Find Usages: ${symbolHint}` : `Find Usages (${allItems.length})`;
    set({
      open: true,
      mode: 'findUsages',
      title,
      query: '',
      loading: false,
      allItems,
      items: allItems.slice(0, 200),
      selectedIndex: 0,
      projectId,
      navigateTarget: null,
      navigateLocation: navigate ?? null,
      languageId: languageId ?? null,
    });
  },

  openImplementations: ({ projectId, targets, symbolHint, role, navigate }) => {
    const allItems = implementationItems(targets);
    set({
      open: true,
      mode: 'implementations',
      title: implementationsTitle(role, symbolHint, allItems.length),
      query: '',
      loading: false,
      allItems,
      items: allItems.slice(0, 200),
      selectedIndex: 0,
      projectId,
      navigateTarget: navigate,
    });
  },

  setQuery: (q) => {
    const { allItems } = get();
    const items = filterItems(allItems, q);
    set({ query: q, items, selectedIndex: 0 });
  },

  moveSelection: (delta) => {
    const { items, selectedIndex } = get();
    if (items.length === 0) return;
    const next = (selectedIndex + delta + items.length) % items.length;
    set({ selectedIndex: next });
  },

  confirm: async () => {
    const { items, selectedIndex, projectId, open, navigateTarget, navigateLocation, languageId } =
      get();
    if (!open || !projectId || items.length === 0) {
      get().close();
      return;
    }
    const item = items[selectedIndex];
    if (!item) return;
    get().close();
    // implementations 模式：目标可能是项目外只读文件 / `jdt://` 虚拟文档，
    // 走注入的 NavigateGoal 通道（不新建导航通道，也不退回读盘式打开）。
    if (navigateTarget && item.target) {
      await navigateTarget(item.target);
      return;
    }
    // findUsages 模式：项目内仍走 openProjectFile（既有行为）；项目外 / `jdt://`
    // 目标走注入的导航端口（editor 域统一打开：只读 + origin + preauth 兜底读）。
    if (item.location) {
      const projectPath =
        useProjectStore.getState().projects.find((p) => p.id === projectId)?.path ?? '';
      const inProject =
        !isJdtUri(item.location.uri) && relativeToRootOrNull(projectPath, item.filePath) !== null;
      if (!inProject) {
        if (navigateLocation) {
          await navigateLocation(item.location);
          return;
        }
        // 无注入端口时的兜底（测试 / 其他调用方）：走 loadDefinitionTargetContent 外部只读通道。
        const lid = languageId ?? '';
        const loaded = await loadDefinitionTargetContent(
          projectId,
          projectPath,
          lid,
          item.location.uri,
        );
        if (loaded.kind === 'unavailable') {
          await useExternalRootsStore.getState().ensure(projectPath, lid);
          const hint = useExternalRootsStore.getState().unavailableHint(projectPath, lid);
          if (hint) showNavigationFailure(loaded.reason, hint);
          else showNavigationFailure(loaded.reason);
          return;
        }
        if (loaded.kind === 'external-readonly') {
          if (isJdtUri(item.location.uri)) {
            // jdt 虚拟目标只有导航端口建得对（readOnly + virtualUri）；无端口时不误走读盘。
            showNavigationFailure('read-failed');
            return;
          }
          const origin =
            useExternalRootsStore.getState().classify(projectPath, lid, item.filePath) ?? undefined;
          await openExternalReadOnlyFile({
            projectId,
            filePath: item.filePath,
            line: item.line,
            column: item.column,
            origin,
          });
          return;
        }
      }
    }
    await openProjectFile({
      projectId,
      filePath: item.filePath,
      line: item.line,
      column: item.column,
    });
  },

  close: () => {
    set({
      open: false,
      query: '',
      loading: false,
      allItems: [],
      items: [],
      selectedIndex: 0,
      projectId: null,
      navigateTarget: null,
      navigateLocation: null,
      languageId: null,
    });
  },
}));
