import type { StateCreator } from 'zustand';

import type { HierarchyRole, HierarchyTarget, LspLocation } from '@/features/lsp/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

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
export type LocationNavigate = (location: LspLocation) => void | Promise<void>;

export interface SymbolNavState {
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

export interface OpenPaletteState {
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

export type SymbolNavSliceCreator<T> = StateCreator<SymbolNavState, [], [], T>;
export type SymbolNavSet = Parameters<SymbolNavSliceCreator<unknown>>[0];
export type SymbolNavGet = Parameters<SymbolNavSliceCreator<unknown>>[1];
