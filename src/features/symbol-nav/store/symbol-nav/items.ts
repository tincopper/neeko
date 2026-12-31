import { fromFileUri } from '@/features/lsp/api/languageMap';
import type { LspWorkspaceSymbolDto } from '@/features/lsp/api/lspApiTypes';
import type { HierarchyRole, HierarchyTarget, LspLocation } from '@/features/lsp/types';
import { fuzzyFilter } from '@/features/quick-open';
import { isJdtUri, jdtDisplayPath } from '@/shared/utils/jdt';

import { symbolKindLabel, type FlatSymbol } from '../../documentSymbols';

import type { OpenPaletteState, SymbolNavItem, SymbolNavState } from './types';

/** 列表展示上限（前后端各限 200；workspaceSymbols 后端已先限，这里是防御性切片）。 */
export const MAX_VISIBLE_ITEMS = 200;

export function structureItems(symbols: FlatSymbol[], filePath: string): SymbolNavItem[] {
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

export function usagesItems(locations: LspLocation[]): SymbolNavItem[] {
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

/** 路径末段（展示用）；`\\` → `/` 的归一与 `check_path_identity_scope` 台账同源。 */
function fileBaseName(filePath: string): string {
  return filePath.replace(/\\/g, '/').split('/').pop() ?? filePath;
}

/**
 * implementations 模式列表项：`文件:行` + 目标行文本（取不到则回退完整路径）。
 *
 * 预览来自语义层（只读已打开编辑器文档）；本模块**不读盘**。
 */
export function implementationItems(targets: HierarchyTarget[]): SymbolNavItem[] {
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
export function implementationsTitle(
  role: HierarchyRole,
  symbolHint: string | undefined,
  count: number,
): string {
  const base = role === 'interface' ? 'Implementations' : 'Super Method';
  return symbolHint ? `${base} of ${symbolHint}` : `${base} (${count})`;
}

export function filterItems(all: SymbolNavItem[], query: string): SymbolNavItem[] {
  return fuzzyFilter(all, query, (it) => `${it.label} ${it.description}`, MAX_VISIBLE_ITEMS);
}

/** workspace/symbol 结果 → 列表项（保留原始 uri + range 供统一导航打开）。 */
export function workspaceSymbolItems(symbols: LspWorkspaceSymbolDto[]): SymbolNavItem[] {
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

/** 列表页状态：全量项 + 首屏切片 + 选中归零（各 open / 搜索结果共用）。 */
export function itemsPageState(
  allItems: SymbolNavItem[],
): Pick<SymbolNavState, 'allItems' | 'items' | 'selectedIndex'> {
  return {
    allItems,
    items: allItems.slice(0, MAX_VISIBLE_ITEMS),
    selectedIndex: 0,
  };
}

/** 打开 palette 的公共状态：一次写齐所有共享字段，避免各 open 动作漏重置。 */
export function openPaletteState(opts: OpenPaletteState): Partial<SymbolNavState> {
  return {
    open: true,
    mode: opts.mode,
    title: opts.title,
    query: '',
    loading: opts.loading ?? false,
    ...itemsPageState(opts.allItems),
    projectId: opts.projectId,
    projectPath: opts.projectPath ?? null,
    languageId: opts.languageId ?? null,
    truncated: opts.truncated ?? false,
    navigateTarget: opts.navigateTarget ?? null,
    navigateLocation: opts.navigateLocation ?? null,
  };
}

/** 关闭后的空状态（防止上一次模式的项目 / 端口 / 结果泄漏到下一次打开）。 */
export const CLOSED_PALETTE_STATE: Partial<SymbolNavState> = {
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
