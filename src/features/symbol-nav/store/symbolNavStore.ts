/**
 * Symbol palette store：File Structure / Find Usages / Implementations / Go to Symbol。
 */
import { create } from 'zustand';

import {
  loadDefinitionTargetContent,
  showNavigationFailure,
} from '@/features/lsp/api/definitionTarget';
import { fromFileUri } from '@/features/lsp/api/languageMap';
import { lspRequest, lspWorkspaceSymbols } from '@/features/lsp/api/lspApi';
import type { LspWorkspaceSymbolDto } from '@/features/lsp/api/lspApiTypes';
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';
import type { HierarchyRole, HierarchyTarget, LspLocation } from '@/features/lsp/types';
import { fuzzyFilter, openExternalReadOnlyFile, openProjectFile } from '@/features/quick-open';
import { useProjectStore } from '@/shared/store/projectStore';
import { relativeToRootOrNull } from '@/shared/utils/fileRef';
import { isJdtUri, jdtDisplayPath } from '@/shared/utils/jdt';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { flattenDocumentSymbols, symbolKindLabel, type FlatSymbol } from '../documentSymbols';

export type SymbolNavMode = 'structure' | 'findUsages' | 'implementations' | 'workspaceSymbols';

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
  /**
   * findUsages / workspaceSymbols 模式的原始 LSP 位置（uri / 行列的唯一来源，
   * 外部目标由导航端口消费）。
   */
  location?: LspLocation;
}

/** implementations 模式的跳转执行器（编辑器域注入：一律走 `NavigateGoal`）。 */
export type SymbolNavNavigate = (target: HierarchyTarget) => void | Promise<void>;

/** findUsages / workspaceSymbols 的跳转执行器（编辑器域注入：只读 + origin + virtualUri）。 */
type LocationNavigate = (location: LspLocation) => void | Promise<void>;

/** 列表展示上限（前后端各限 200；workspaceSymbols 后端已先限，这里是防御性切片）。 */
const MAX_VISIBLE_ITEMS = 200;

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
  /** findUsages / workspaceSymbols 模式的跳转执行器（打开时注入，关闭即清空）。 */
  navigateLocation: LocationNavigate | null;
  /** findUsages / workspaceSymbols 快照的语言（外部读授权按 (project, language) 分桶）。 */
  languageId: string | null;
  /** workspaceSymbols 模式：结果因 URI / 数量上限被截断（提示收窄 query）。 */
  truncated: boolean;
  /** workspaceSymbols 模式：查询所需的项目根（打开时注入）。 */
  projectPath: string | null;

  openWorkspaceSymbols: (opts: {
    projectId: ProjectId;
    projectPath: string;
    languageId: string;
    /** 跳转执行器：项目内/外/JDT 目标统一由 editor 域打开（只读 + origin + virtualUri）。 */
    navigate?: LocationNavigate;
  }) => void;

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
    navigate?: LocationNavigate;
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

/** LSP 文档 uri → 展示路径（`jdt://` 展示身份 / 常规 file uri）。 */
function displayPathOfUri(uri: string): string {
  return isJdtUri(uri) ? jdtDisplayPath(uri) : fromFileUri(uri);
}

function usagesItems(locations: LspLocation[]): SymbolNavItem[] {
  return locations.map((loc, i) => {
    const filePath = displayPathOfUri(loc.uri);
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
    const filePath = displayPathOfUri(target.uri);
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
  return fuzzyFilter(all, query, (it) => `${it.label} ${it.description}`, MAX_VISIBLE_ITEMS);
}

/** workspace-symbol 查询去抖窗口（输入停顿后发起；空 query 不发请求）。 */
const WORKSPACE_SYMBOL_DEBOUNCE_MS = 200;

let workspaceSymbolTimer: ReturnType<typeof setTimeout> | null = null;
let workspaceSymbolSeq = 0;

/** 取消在途查询并开启新一代查询（清定时器 + 递增代次）；返回新代次。 */
function nextWorkspaceSearchSeq(): number {
  if (workspaceSymbolTimer !== null) {
    clearTimeout(workspaceSymbolTimer);
    workspaceSymbolTimer = null;
  }
  workspaceSymbolSeq += 1;
  return workspaceSymbolSeq;
}

/** 响应是否仍属于当前模式与 query（代次 + 当前 query 双重货币性）。 */
function isCurrentWorkspaceSearch(seq: number, query?: string): boolean {
  if (seq !== workspaceSymbolSeq) return false;
  const state = useSymbolNavStore.getState();
  if (!state.open || state.mode !== 'workspaceSymbols') return false;
  return query === undefined || state.query.trim() === query;
}

/** workspace/symbol 结果 → 列表项（保留原始 uri + range 供统一导航打开）。 */
function workspaceSymbolItems(symbols: LspWorkspaceSymbolDto[]): SymbolNavItem[] {
  return symbols.map((s, i) => {
    const filePath = displayPathOfUri(s.uri);
    const kind = symbolKindLabel(s.kind);
    const container = s.containerName ? ` in ${s.containerName}` : '';
    return {
      id: `wsym-${i}-${s.uri}-${s.range.start.line}-${s.name}`,
      label: s.name,
      description: `${kind}${container} · ${filePath}`,
      filePath,
      line: s.range.start.line + 1,
      column: s.range.start.character,
      depth: 0,
      location: { uri: s.uri, range: s.range },
    };
  });
}

async function runWorkspaceSymbolSearch(seq: number, query: string): Promise<void> {
  if (!isCurrentWorkspaceSearch(seq, query)) return;
  const { projectId, projectPath, languageId } = useSymbolNavStore.getState();
  if (!projectId || !projectPath || !languageId) {
    // 缺查询上下文（理论上不可达）：必须收掉 loading，不能留下永久 spinner。
    useSymbolNavStore.setState({ loading: false });
    return;
  }
  try {
    const result = await lspWorkspaceSymbols(projectPath, languageId, query);
    if (!isCurrentWorkspaceSearch(seq)) return;
    const allItems = workspaceSymbolItems(result.symbols);
    useSymbolNavStore.setState({
      loading: false,
      allItems,
      items: allItems.slice(0, MAX_VISIBLE_ITEMS),
      truncated: result.truncated,
      selectedIndex: 0,
    });
  } catch (e) {
    console.error('[LSP] workspace/symbol failed:', e);
    if (!isCurrentWorkspaceSearch(seq)) return;
    useSymbolNavStore.setState({ loading: false, items: [], allItems: [] });
  }
}

function scheduleWorkspaceSymbolSearch(query: string): void {
  const seq = nextWorkspaceSearchSeq();
  workspaceSymbolTimer = setTimeout(() => {
    workspaceSymbolTimer = null;
    void runWorkspaceSymbolSearch(seq, query);
  }, WORKSPACE_SYMBOL_DEBOUNCE_MS);
}

interface OpenPaletteState {
  mode: SymbolNavMode;
  title: string;
  projectId: ProjectId;
  allItems: SymbolNavItem[];
  loading?: boolean;
  projectPath?: string | null;
  languageId?: string | null;
  truncated?: boolean;
  navigateTarget?: SymbolNavNavigate | null;
  navigateLocation?: LocationNavigate | null;
}

/** 打开 palette 的公共状态：一次写齐所有共享字段，避免各 open 动作漏重置。 */
function openPaletteState(opts: OpenPaletteState): Partial<SymbolNavState> {
  return {
    open: true,
    mode: opts.mode,
    title: opts.title,
    query: '',
    loading: opts.loading ?? false,
    allItems: opts.allItems,
    items: opts.allItems.slice(0, MAX_VISIBLE_ITEMS),
    selectedIndex: 0,
    projectId: opts.projectId,
    projectPath: opts.projectPath ?? null,
    languageId: opts.languageId ?? null,
    truncated: opts.truncated ?? false,
    navigateTarget: opts.navigateTarget ?? null,
    navigateLocation: opts.navigateLocation ?? null,
  };
}

/** 关闭后的空状态（防止上一次模式的项目 / 端口 / 结果泄漏到下一次打开）。 */
const CLOSED_PALETTE_STATE: Partial<SymbolNavState> = {
  open: false,
  query: '',
  loading: false,
  allItems: [],
  items: [],
  selectedIndex: 0,
  projectId: null,
  projectPath: null,
  truncated: false,
  navigateTarget: null,
  navigateLocation: null,
  languageId: null,
};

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
  truncated: false,
  projectPath: null,

  openWorkspaceSymbols: ({ projectId, projectPath, languageId, navigate }) => {
    nextWorkspaceSearchSeq();
    set(
      openPaletteState({
        mode: 'workspaceSymbols',
        title: 'Go to Symbol',
        projectId,
        allItems: [],
        projectPath,
        languageId,
        navigateLocation: navigate ?? null,
      }),
    );
  },

  openStructure: ({ projectId, projectPath, languageId, uri, filePath }) => {
    nextWorkspaceSearchSeq();
    set(
      openPaletteState({
        mode: 'structure',
        title: 'File Structure',
        projectId,
        allItems: [],
        loading: true,
      }),
    );

    void (async () => {
      try {
        const raw = await lspRequest(projectPath, languageId, 'textDocument/documentSymbol', {
          textDocument: { uri },
        });
        if (!get().open || get().mode !== 'structure') return;
        const allItems = structureItems(flattenDocumentSymbols(raw), filePath);
        set({
          loading: false,
          allItems,
          items: allItems.slice(0, MAX_VISIBLE_ITEMS),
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
    nextWorkspaceSearchSeq();
    const allItems = usagesItems(locations);
    const title = symbolHint ? `Find Usages: ${symbolHint}` : `Find Usages (${allItems.length})`;
    set(
      openPaletteState({
        mode: 'findUsages',
        title,
        projectId,
        allItems,
        languageId: languageId ?? null,
        navigateLocation: navigate ?? null,
      }),
    );
  },

  openImplementations: ({ projectId, targets, symbolHint, role, navigate }) => {
    nextWorkspaceSearchSeq();
    const allItems = implementationItems(targets);
    set(
      openPaletteState({
        mode: 'implementations',
        title: implementationsTitle(role, symbolHint, allItems.length),
        projectId,
        allItems,
        navigateTarget: navigate,
      }),
    );
  },

  setQuery: (q) => {
    const { allItems, mode } = get();
    if (mode !== 'workspaceSymbols') {
      set({ query: q, items: filterItems(allItems, q), selectedIndex: 0 });
      return;
    }
    // workspaceSymbols：查询由服务器过滤（不搬全量索引），去抖后发起；空 query 不发请求。
    const trimmed = q.trim();
    if (!trimmed) {
      nextWorkspaceSearchSeq();
      set({
        query: q,
        items: [],
        allItems: [],
        selectedIndex: 0,
        loading: false,
        truncated: false,
      });
      return;
    }
    set({ query: q, items: [], selectedIndex: 0, loading: true, truncated: false });
    scheduleWorkspaceSymbolSearch(trimmed);
  },

  moveSelection: (delta) => {
    const { items, selectedIndex } = get();
    if (items.length === 0) return;
    const next = (selectedIndex + delta + items.length) % items.length;
    set({ selectedIndex: next });
  },

  confirm: async () => {
    const {
      items,
      selectedIndex,
      projectId,
      open,
      mode,
      navigateTarget,
      navigateLocation,
      languageId,
    } = get();
    if (!open || !projectId || items.length === 0) {
      get().close();
      return;
    }
    const item = items[selectedIndex];
    if (!item) return;
    get().close();
    // workspaceSymbols 模式：项目内/外/JDT 目标一律走注入的 editor 导航端口
    //（统一处理 FileRef 身份、只读、origin 与 JDT virtualUri）；缺端口时不退回读盘路径。
    if (mode === 'workspaceSymbols') {
      if (item.location && navigateLocation) {
        await navigateLocation(item.location);
      } else {
        showNavigationFailure('read-failed');
      }
      return;
    }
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
    nextWorkspaceSearchSeq();
    set(CLOSED_PALETTE_STATE);
  },
}));
