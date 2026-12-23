/**
 * 外部子树的展开态 + 子项缓存（从 `useExternalLibrariesTree` 抽出，守 300 行 ratchet）。
 *
 * 三个事实只在这里：**哪些节点展开**、**每个节点的子项**、**每个节点的加载态**，
 * 外加懒加载发现的子节点元数据（叠加在快照模型的 meta 之上）。
 *
 * 复位判据是**输入变化**（项目 / 语言集合）而不是「模型变化」—— 重探工具链会换模型，
 * 但用户的展开态与已加载子项必须保留（否则点一次 Rescan 面板整体折叠）。
 *
 * **切换项目不串数据**：全部状态带**输入键**，键不匹配时派生为空。若只在 effect 里
 * `setX(new Map())` 复位，新项目首帧会带着上一个项目的展开态 / 子项 / 懒加载元数据渲染
 * （用户可见「切项目后 External Libraries 里还是旧项目的目录」）。
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';

import type { LspExternalRootListingDto } from '@/features/lsp/api/lspApiTypes';
import { useScopedState } from '@/shared/hooks/useScopedState';
import type { DirLoadState, FileTreeViewNode } from '@/shared/types';
import { relativeToRootOrNull } from '@/shared/utils/fileRef';

import {
  buildExternalChildren,
  EXTERNAL_LIBRARIES_ROOT_ID,
  type ExternalNodeMeta,
  type ExternalTreeModel,
} from '../utils/externalLibraryTree';

/** 键不匹配时复用的空值（模块级常量：身份稳定，避免每次渲染新建）。 */
const EMPTY_SET: Set<string> = new Set();
const EMPTY_CHILDREN: Map<string, FileTreeViewNode[]> = new Map();
const EMPTY_LOAD_STATES: Map<string, DirLoadState> = new Map();
const EMPTY_META: Map<string, ExternalNodeMeta> = new Map();

export interface UseExternalTreeExpansionParams {
  projectPath: string | null;
  model: ExternalTreeModel;
  /** 输入复位键（项目 + 语言集合）：变化即作废全部展开态与缓存。 */
  resetKey: string;
  /** 门控列举（调用方注入 projectPath 绑定）。 */
  listChildren: (
    meta: ExternalNodeMeta,
    subpath: string | undefined,
  ) => Promise<LspExternalRootListingDto>;
}

export interface ExternalTreeExpansion {
  /** 有效元数据 = 快照模型 meta + 懒加载发现的子项 meta。 */
  meta: Map<string, ExternalNodeMeta>;
  /** 读取元数据（身份稳定；无则 undefined）。 */
  getMeta: (id: string) => ExternalNodeMeta | undefined;
  children: Map<string, FileTreeViewNode[]>;
  loadStates: Map<string, DirLoadState>;
  expanded: Set<string>;
  selectedPath: string | null;
  select: (id: string) => void;
  clearSelection: () => void;
  toggle: (id: string) => Promise<void>;
  /** 确保展开（幂等；已展开不收起）。供定位流程逐级展开祖先链。 */
  ensureExpanded: (id: string) => Promise<void>;
  retry: (id: string) => Promise<void>;
  /** 丢弃子项缓存并重新列举。 */
  reload: (id: string) => Promise<void>;
}

export function useExternalTreeExpansion({
  projectPath,
  model,
  resetKey,
  listChildren,
}: UseExternalTreeExpansionParams): ExternalTreeExpansion {
  // 五个状态都带输入键（`useScopedState`）：键一变，派生立刻为空 —— 陈旧数据
  // **不可表示**，不依赖 effect 抢时序（详见该 hook 的文档）。
  const [expanded, setExpanded] = useScopedState<Set<string>>(resetKey, EMPTY_SET);
  const [children, setChildren] = useScopedState<Map<string, FileTreeViewNode[]>>(
    resetKey,
    EMPTY_CHILDREN,
  );
  const [loadStates, setLoadStates] = useScopedState<Map<string, DirLoadState>>(
    resetKey,
    EMPTY_LOAD_STATES,
  );
  const [selectedPath, setSelectedPath] = useScopedState<string | null>(resetKey, null);
  const [extraMeta, setExtraMeta] = useScopedState<Map<string, ExternalNodeMeta>>(
    resetKey,
    EMPTY_META,
  );

  const meta = useMemo(() => {
    if (extraMeta.size === 0) return model.meta;
    const merged = new Map(model.meta);
    for (const [id, entry] of extraMeta) merged.set(id, entry);
    return merged;
  }, [model.meta, extraMeta]);

  const expandedRef = useRef(expanded);
  const childrenRef = useRef(children);
  const metaRef = useRef(meta);
  // 三个 ref 在同一个 effect 同步（前端架构约定 3）；loadChildren 内部另行同步写入，
  // 使 locate 的连续展开无需等待下一次渲染。
  useEffect(() => {
    metaRef.current = meta;
    expandedRef.current = expanded;
    childrenRef.current = children;
  }, [meta, expanded, children]);

  const applyExpanded = useCallback(
    (next: Set<string>) => {
      expandedRef.current = next;
      setExpanded(() => next);
    },
    [setExpanded],
  );

  const expandId = useCallback(
    (id: string) => {
      if (expandedRef.current.has(id)) return;
      applyExpanded(new Set(expandedRef.current).add(id));
    },
    [applyExpanded],
  );

  const collapseId = useCallback(
    (id: string) => {
      if (!expandedRef.current.has(id)) return;
      const next = new Set(expandedRef.current);
      next.delete(id);
      applyExpanded(next);
    },
    [applyExpanded],
  );

  const cacheChildren = useCallback(
    (id: string, nodes: FileTreeViewNode[]) => {
      const next = new Map(childrenRef.current).set(id, nodes);
      childrenRef.current = next;
      setChildren(() => next);
    },
    [setChildren],
  );

  const loadChildren = useCallback(
    async (id: string) => {
      const entry = metaRef.current.get(id);
      if (!entry || entry.disabled || !projectPath) return;
      const preset = model.presetChildren.get(id);
      if (preset) {
        cacheChildren(id, preset);
        return;
      }
      setLoadStates((prev) => new Map(prev).set(id, 'loading'));
      try {
        // 归档节点：`subpath` 是**相对归档根的条目前缀**（不是文件系统路径）；
        // 文件系统节点：`subpath` 是相对根的子目录（走 fileRef 边界函数剥根）。
        const subpath = entry.archive
          ? entry.archive.entryPath || undefined
          : entry.id === entry.rootPath
            ? undefined
            : (relativeToRootOrNull(entry.rootPath, entry.id) ?? undefined);
        // 门控的 `rootPath`：归档内节点（含可展开的 `.jar` 自身）一律用**归档路径**。
        // 嵌套归档的 `entry.rootPath` 仍是外层依赖根（注册条目是那个目录），拿它去
        // 列举只会再列一遍目录（上级树），拿归档路径才由后端按归档浏览解析。
        const listing = await listChildren(
          entry.archive ? { ...entry, rootPath: entry.archive.archivePath } : entry,
          subpath,
        );
        const built = buildExternalChildren(entry, listing);
        // 同步更新 meta ref：locate 的连续展开需要立即读到子项 meta。
        const nextMeta = new Map(metaRef.current);
        for (const m of built.meta) nextMeta.set(m.id, m);
        metaRef.current = nextMeta;
        cacheChildren(id, built.nodes);
        setExtraMeta((prev) => {
          const merged = new Map(prev);
          for (const m of built.meta) merged.set(m.id, m);
          return merged;
        });
        setLoadStates((prev) => new Map(prev).set(id, 'loaded'));
      } catch {
        setLoadStates((prev) => new Map(prev).set(id, 'error'));
      }
    },
    [projectPath, model.presetChildren, listChildren, cacheChildren, setExtraMeta, setLoadStates],
  );

  const toggle = useCallback(
    async (id: string) => {
      if (id === EXTERNAL_LIBRARIES_ROOT_ID) {
        if (expandedRef.current.has(id)) collapseId(id);
        else expandId(id);
        return;
      }
      const entry = metaRef.current.get(id);
      if (!entry || entry.disabled) return;
      if (expandedRef.current.has(id)) {
        collapseId(id);
        return;
      }
      expandId(id);
      if (!childrenRef.current.has(id)) {
        await loadChildren(id);
      }
    },
    [collapseId, expandId, loadChildren],
  );

  const ensureExpanded = useCallback(
    async (id: string) => {
      if (id !== EXTERNAL_LIBRARIES_ROOT_ID) {
        const entry = metaRef.current.get(id);
        if (!entry || entry.disabled) return;
        // 只有目录 / 库根 / 可展开归档才需要展开；文件叶子跳过。
        if (entry.kind !== 'dir' && entry.kind !== 'library' && !entry.expandableArchive) return;
      }
      expandId(id);
      if (id !== EXTERNAL_LIBRARIES_ROOT_ID && !childrenRef.current.has(id)) {
        await loadChildren(id);
      }
    },
    [expandId, loadChildren],
  );

  const retry = useCallback(
    async (id: string) => {
      setLoadStates((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      expandId(id);
      await loadChildren(id);
    },
    [expandId, loadChildren, setLoadStates],
  );

  const reload = useCallback(
    async (id: string) => {
      if (childrenRef.current.has(id)) {
        const next = new Map(childrenRef.current);
        next.delete(id);
        childrenRef.current = next;
        setChildren(() => next);
      }
      setLoadStates((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      await loadChildren(id);
    },
    [loadChildren, setChildren, setLoadStates],
  );

  const select = useCallback(
    (id: string) => {
      setSelectedPath(() => id);
    },
    [setSelectedPath],
  );

  const clearSelection = useCallback(() => {
    setSelectedPath((prev) => (prev === null ? prev : null));
  }, [setSelectedPath]);

  const getMeta = useCallback((id: string) => metaRef.current.get(id), []);

  return {
    meta,
    getMeta,
    children,
    loadStates,
    expanded,
    selectedPath,
    select,
    clearSelection,
    toggle,
    ensureExpanded,
    retry,
    reload,
  };
}
