/**
 * External Libraries 合成树模型（纯函数）。
 *
 * 从注册表快照构建「External Libraries」顶层节点与其下的库根/依赖条目分组；
 * 展开时的子项由 `buildExternalChildren` 把门控列目录结果转为视图节点。
 * 节点 id 规则：
 * - 顶层合成节点：`extlib:root`；
 * - 库根 / 目录 / 文件：目标环境内绝对路径（与工作区相对路径不相交）；
 * - 归档内节点：`extlib:archive:<archivePath>:<entryPath>` 合成 id（不是真实目录）。
 * 文件身份不靠该前缀（打开时仍传绝对 fs 路径），前缀只用于区分合成节点。
 */
import { getLspLanguageId } from '@/features/lsp/api/languageMap';
import type {
  LspExternalRootDto,
  LspExternalRootListingDto,
  LspExternalRootSnapshotDto,
} from '@/features/lsp/api/lspApiTypes';
import type { FileNode, FileOrigin, FileTreeExternalBadge, FileTreeViewNode } from '@/shared/types';
import { relativeToRootOrNull, sameFileAt } from '@/shared/utils/fileRef';
import { getFileName } from '@/shared/utils/fileTree';

import type { ExternalLocateTarget } from '../types';

/** External Libraries 顶层合成节点 id。 */
export const EXTERNAL_LIBRARIES_ROOT_ID = 'extlib:root';

/** 归档内节点的合成 id：`extlib:archive:<archivePath>:<entryPath>`。 */
function archiveNodeId(archivePath: string, entryPath: string): string {
  return `extlib:archive:${archivePath}:${entryPath}`;
}

export type ExternalNodeKind = 'library' | 'dir' | 'file';

/** 外部节点元数据（侧车表：节点 id → 列举门控/打开参数）。 */
export interface ExternalNodeMeta {
  languageId: string;
  /** 列举门控用的根路径（库根或依赖条目路径）。 */
  rootPath: string;
  /** 节点 id（库根/目录/文件为绝对路径；归档内节点为合成 id）。 */
  id: string;
  /** 打开文件时写入 tab 的 origin（最长前缀语义：条目内文件用条目 origin）。 */
  origin: FileOrigin;
  kind: ExternalNodeKind;
  /** 不可展开（不可用根）。 */
  disabled: boolean;
  /**
   * 文件形态但可展开（`archiveContainers`：`.jar` 这类「本身是库」的文件）。
   * 为 true 时行渲染出展开箭头，`is_dir` 仍为 false（点击打开 ≠ 展开）。
   */
  expandableArchive?: boolean;
  /** 该节点代表「可下载源码的归档」（无源码 jar 行尾的下载图标）。 */
  downloadableArchive?: boolean;
  /** 下载图标的 hover 提示（`Download xxx-sources.jar`，名字由后端给）。 */
  downloadHint?: string;
  /** 该节点是在哪个父节点列举时产生的（下载完成后要重新列举父节点，让行变为可展开）。 */
  parentId?: string;
  /** 不可用提示。 */
  hint?: string;
  /**
   * 归档条目上下文（Archive 根内节点，或「本身是归档」的库文件节点）：
   * 列举/读取用的归档路径与条目前缀。`entryPath` 为空 = 归档根层。
   */
  archive?: { archivePath: string; entryPath: string };
}

export interface ExternalTreeModel {
  /** 顶层合成节点（无任何根时 null → 不渲染节点）。 */
  topNode: FileTreeViewNode | null;
  /** 节点 id → 元数据（库根 / 目录 / 文件 / 归档内节点）。 */
  meta: Map<string, ExternalNodeMeta>;
  /** 顶层节点 children：各语言库根（不可用根也在内，禁用态带 hint）。 */
  libraryNodes: FileTreeViewNode[];
  /** 预置静态子节点（依赖条目挂在 DependencyCache 根下；展开无需 IPC）。 */
  presetChildren: Map<string, FileTreeViewNode[]>;
}

export const EMPTY_EXTERNAL_TREE_MODEL: ExternalTreeModel = {
  topNode: null,
  meta: new Map(),
  libraryNodes: [],
  presetChildren: new Map(),
};

/** 从已加载的工作区目录缓存推导语言集合（扩展名 → 既有语言映射，不另建语言表）。 */
export function deriveLanguagesFromDirs(dirs: Record<string, FileNode[]>): string[] {
  const set = new Set<string>();
  for (const list of Object.values(dirs)) {
    for (const node of list) {
      if (node.is_dir) continue;
      const lid = getLspLanguageId(node.name);
      if (lid) set.add(lid);
    }
  }
  return [...set].sort();
}

function rootOrigin(root: LspExternalRootDto): FileOrigin {
  return { kind: root.kind, label: root.label, rootPath: root.path };
}

function entryOrigin(entry: LspExternalRootDto): FileOrigin {
  return { kind: entry.kind, label: entry.label, rootPath: entry.path };
}

function libraryBadge(root: LspExternalRootDto): FileTreeExternalBadge {
  // 行上只显示 label（如 `JDK 21.0.2`）+ 不可用 hint；**不渲染分类徽标**
  // （SdkStdlib / DependencyCache / Archive 是实现细节，用户不需要）。
  return {
    label: root.label,
    disabled: !root.available,
    hint: root.hint,
  };
}

/**
 * 从注册表快照构建外部库树模型（纯函数）。
 *
 * - 无任何根/条目 → `topNode` 为 null（不渲染 External Libraries 节点）；
 * - 库根一级（含不可用根，禁用态带 hint）；
 * - DependencyCache 的依赖条目嵌套在其根之下（按根路径包含判定，走 fileRef 边界函数）；
 * - 找不到对应根的孤儿条目直挂顶层（简单规则，不丢弃）。
 */
export function buildExternalTreeModel(
  snapshots: Array<{ languageId: string; snapshot: LspExternalRootSnapshotDto }>,
): ExternalTreeModel {
  const meta = new Map<string, ExternalNodeMeta>();
  const libraryNodes: FileTreeViewNode[] = [];
  const presetChildren = new Map<string, FileTreeViewNode[]>();
  let rootCount = 0;

  for (const { languageId, snapshot } of snapshots) {
    const roots = snapshot.roots ?? [];
    const entries = snapshot.entries ?? [];
    const nestedEntries = new Set<string>();

    for (const root of roots) {
      rootCount += 1;
      meta.set(root.path, {
        languageId,
        rootPath: root.path,
        id: root.path,
        origin: rootOrigin(root),
        kind: 'library',
        disabled: !root.available,
        hint: root.hint,
        // 归档根：rootPath 本身是归档文件，条目用相对路径串（前缀空 = 归档根）
        ...(root.kind === 'archive' ? { archive: { archivePath: root.path, entryPath: '' } } : {}),
      });
      libraryNodes.push({
        name: root.label,
        path: root.path,
        is_dir: true,
        children: [],
        external: libraryBadge(root),
      });

      if (root.kind !== 'dependencyCache' || !root.available) continue;
      const nested = entries.filter((e) => relativeToRootOrNull(root.path, e.path) !== null);
      if (nested.length === 0) continue;
      const children: FileTreeViewNode[] = nested.map((entry) => {
        nestedEntries.add(entry.path);
        meta.set(entry.path, {
          languageId,
          rootPath: entry.path,
          id: entry.path,
          origin: entryOrigin(entry),
          kind: 'dir',
          disabled: false,
        });
        return {
          name: entry.label,
          path: entry.path,
          is_dir: true,
          children: [],
          external: { label: entry.label },
        };
      });
      presetChildren.set(root.path, children);
    }

    // 孤儿条目（无对应 DependencyCache 根）：直挂顶层，不静默丢弃。
    for (const entry of entries) {
      if (nestedEntries.has(entry.path)) continue;
      meta.set(entry.path, {
        languageId,
        rootPath: entry.path,
        id: entry.path,
        origin: entryOrigin(entry),
        kind: 'dir',
        disabled: false,
      });
      libraryNodes.push({
        name: entry.label,
        path: entry.path,
        is_dir: true,
        children: [],
        external: { label: entry.label },
      });
    }
  }

  if (libraryNodes.length === 0) {
    return EMPTY_EXTERNAL_TREE_MODEL;
  }
  const topNode: FileTreeViewNode = {
    name: 'External Libraries',
    path: EXTERNAL_LIBRARIES_ROOT_ID,
    is_dir: true,
    children: [],
    external: { syntheticRoot: true, count: rootCount },
  };
  return { topNode, meta, libraryNodes, presetChildren };
}

/**
 * 外部树定位计划：按顺序确保展开的节点 id + 最终要选中的叶子 id。
 *
 * `expand` 只含**祖先**（不含叶子）：叶子是文件时展开无意义，且 `ensureExpanded` 会跳过。
 */
export interface ExternalLocatePlan {
  expand: string[];
  leafId: string;
}

/** 库根 / 依赖条目候选（最长前缀匹配的输入；携带 languageId 供同语言优先）。 */
interface RootCandidate {
  path: string;
  languageId: string | null;
}

/** 收集模型里所有「库根 / 依赖条目」候选（携带 languageId 供同语言优先）。 */
function rootCandidatesOf(model: ExternalTreeModel): RootCandidate[] {
  const candidates: RootCandidate[] = [];
  const add = (path: string) => {
    candidates.push({ path, languageId: model.meta.get(path)?.languageId ?? null });
  };
  for (const node of model.libraryNodes) add(node.path);
  for (const children of model.presetChildren.values()) {
    for (const child of children) add(child.path);
  }
  return candidates;
}

/** 路径是否位于根下（含根自身）；同文件判定走 FileRef 边界函数。 */
function rootContains(root: string, targetPath: string): boolean {
  return sameFileAt('', root, targetPath) || relativeToRootOrNull(root, targetPath) !== null;
}

/** 最长前缀命中的根/条目（含根自身）；无命中返回 null。 */
function longestContainingRoot(
  roots: readonly RootCandidate[],
  targetPath: string,
  languageId: string | null,
): string | null {
  const pickLongest = (candidates: readonly RootCandidate[]): string | null => {
    let best: RootCandidate | null = null;
    for (const root of candidates) {
      if (!rootContains(root.path, targetPath)) continue;
      if (!best || root.path.length > best.path.length) best = root;
    }
    return best?.path ?? null;
  };
  // 同语言根优先（同名/嵌套根按 tab 语言区分）；同语言无命中再回退全部根。
  if (languageId) {
    const preferred = pickLongest(roots.filter((root) => root.languageId === languageId));
    if (preferred) return preferred;
  }
  return pickLongest(roots);
}

/** 依赖条目所属的父库根（presetChildren 的嵌套关系；非嵌套条目返回空）。 */
function rootAncestorsOf(model: ExternalTreeModel, root: string): string[] {
  for (const [parentPath, children] of model.presetChildren) {
    if (children.some((child) => child.path === root)) return [parentPath];
  }
  return [];
}

/** 定位展开链的公共头部：顶层合成节点 + 父库根 + 命中根。 */
function rootExpansion(model: ExternalTreeModel, root: string): string[] {
  return [EXTERNAL_LIBRARIES_ROOT_ID, ...rootAncestorsOf(model, root), root];
}

/** `root → target` 的节点 id 链（含 target 自身；target 等于 root 时为空）。 */
function pathChain(root: string, targetPath: string): string[] {
  const rel = relativeToRootOrNull(root, targetPath);
  if (!rel) return [];
  // 节点 id 跟随根的路径分隔符形态（Windows 后端节点 id 为反斜杠）。
  const sep = root.includes('\\') ? '\\' : '/';
  const chain: string[] = [];
  let current = root;
  for (const segment of rel.split('/').filter(Boolean)) {
    current = `${current}${sep}${segment}`;
    chain.push(current);
  }
  return chain;
}

/**
 * 计算外部树定位计划（纯函数）。
 *
 * - `external-fs`：按最长包含根/条目剥出相对路径，逐级前缀即祖先链；
 * - `external-archive`：先定位**可见**归档节点的祖先链，再按 `entryPath` 段生成归档内
 *   节点 id。
 *
 * 找不到（目标不在任何已注册根下）返回 null。归档容器可以是冷启动后才由列举发现的
 * 节点（如 Maven jar），命中校验由调用方在逐级展开后完成。
 */
export function planExternalLocate(
  target: ExternalLocateTarget,
  model: ExternalTreeModel,
): ExternalLocatePlan | null {
  const roots = rootCandidatesOf(model);

  if (target.kind === 'external-fs') {
    const root = longestContainingRoot(roots, target.path, target.languageId);
    if (!root) return null;
    const chain = pathChain(root, target.path);
    return {
      expand: [...new Set([...rootExpansion(model, root), ...chain.slice(0, -1)])],
      leafId: chain[chain.length - 1] ?? root,
    };
  }

  const { archivePath, entryPath, languageId } = target;
  const root = longestContainingRoot(roots, archivePath, languageId);
  if (!root) return null;

  const segments = entryPath.split('/').filter(Boolean);
  const archiveNodes = segments.map((_, i) =>
    archiveNodeId(archivePath, segments.slice(0, i + 1).join('/')),
  );
  const expand = [
    ...new Set([
      ...rootExpansion(model, root),
      ...pathChain(root, archivePath),
      ...archiveNodes.slice(0, -1),
    ]),
  ];
  const leafId = archiveNodes[archiveNodes.length - 1] ?? archivePath;
  return { expand, leafId };
}

/**
 * 把门控列目录结果转为外部子节点（纯函数）。
 *
 * 目录在前、文件在后；文件带只读标记，归档容器（`.jar`）为可展开文件行，
 * 缺源码归档为下载入口行。
 */
export function buildExternalChildren(
  parent: ExternalNodeMeta,
  listing: LspExternalRootListingDto,
): { nodes: FileTreeViewNode[]; meta: ExternalNodeMeta[] } {
  const nodes: FileTreeViewNode[] = [];
  const metas: ExternalNodeMeta[] = [];

  /**
   * 推入一个子节点 + 其元数据。
   *
   * `extra` 是本分支特有的元数据（归档上下文 / 可展开 / 可下载）—— 走参数而不是
   * 「先 push 再 `metas[len-1] = {...}`」回填：回填写法会先造出一个缺字段的中间态，
   * 且依赖「刚推入的一定是最后一个」这个隐式位置契约。
   */
  const pushNode = (
    id: string,
    name: string,
    isDir: boolean,
    kind: ExternalNodeKind,
    badge: FileTreeExternalBadge,
    extra?: Partial<ExternalNodeMeta>,
  ) => {
    metas.push({
      languageId: parent.languageId,
      rootPath: parent.rootPath,
      id,
      origin: parent.origin,
      kind,
      disabled: false,
      parentId: parent.id,
      // 归档上下文随子树继承（叶子读取与下一层列举都要它）
      ...(parent.archive ? { archive: parent.archive } : {}),
      ...extra,
    });
    nodes.push({ name, path: id, is_dir: isDir, children: [], external: badge });
  };

  for (const dir of listing.dirs ?? []) {
    pushNode(dir, getFileName(dir), true, 'dir', {});
  }
  for (const file of listing.files ?? []) {
    pushNode(file, getFileName(file), false, 'file', { readOnly: true });
  }
  // 归档根（JDK src.zip / -sources.jar）：条目是**相对归档根的路径串**，不是文件系统
  // 路径；节点 id 用合成前缀（`extlib:archive:<archivePath>:<entry>`），元数据携带
  // 「归档路径 + 条目前缀」供下一层列举与叶子读取（IDEA 式包目录逐层展开）。
  // 归档上下文锚定**树上可见的归档节点**：`listing.archiveSourcePath` 是后端
  // `effective_archive` 选出的物理读取归档（如 Maven 隐藏的 `-sources.jar`），
  // 不可见、不得写进节点 id 或 tab locator；读取仍由后端按 effective_archive 选源。
  const archivePath = parent.archive?.archivePath ?? parent.rootPath;
  const pushArchiveNode = (entryPath: string, isDir: boolean) => {
    const id = archiveNodeId(archivePath, entryPath);
    pushNode(
      id,
      getFileName(entryPath),
      isDir,
      isDir ? 'dir' : 'file',
      isDir ? {} : { readOnly: true },
      {
        // 归档节点的归档上下文指向**自己这一层**（下一层列举用 entryPath 作前缀）
        archive: { archivePath, entryPath },
      },
    );
  };
  // 无源码的二进制 jar：**不铺任何子行**（Neeko 不反编译 .class，铺空包目录只会让人
  // 以为「文件丢了」）。下载入口挂在 jar 行尾的图标上（见下方 archiveContainers）。
  const archiveIsBinary = parent.archive !== undefined && listing.archiveHasSources === false;
  if (!archiveIsBinary) {
    // 目录优先：同一路径若同时出现在两个列表里，只按目录渲染一次。
    // 后端已丢弃 zip 的目录条目（`foo/`），这里是**前端侧的 key 唯一性保险** ——
    // 两个 id 相同的节点会让 React key 冲突，两行叠在同一个 translateY 上
    // （2026-12-17 实测：hutool jar 的 META-INF / cn 各显示两份）。
    const dirSet = new Set(listing.archiveDirs ?? []);
    for (const dir of dirSet) pushArchiveNode(dir, true);
    for (const file of listing.archiveFiles ?? []) {
      if (!dirSet.has(file)) pushArchiveNode(file, false);
    }
  }

  // 「本身是归档」的库文件（Maven 的 `.jar`）：IDEA 的 jar 模型 —— 节点本身是文件
  // （点击可打开二进制占位），但它**可展开**，子项是归档内的包目录与条目。
  for (const container of listing.archiveContainers ?? []) {
    // 有 sibling 源码 jar：可展开（展开内容来自源码 jar）。
    pushNode(
      container,
      getFileName(container),
      false,
      'file',
      { expandable: true },
      {
        archive: { archivePath: container, entryPath: '' },
        expandableArchive: true,
      },
    );
  }

  // 缺源码的二进制 jar：**不新增行**，只在 jar 行尾挂下载图标（IDEA 的 Download Sources）。
  // 不铺空包目录（Neeko 不反编译 .class，空目录只会让人以为「文件丢了」）。
  for (const archive of listing.downloadableArchives ?? []) {
    pushNode(
      archive.path,
      getFileName(archive.path),
      false,
      'file',
      {
        downloadSources: true,
        ...(archive.sourcesName ? { downloadHint: `Download ${archive.sourcesName}` } : {}),
      },
      // 下载目标 = 该 jar 自身
      { archive: { archivePath: archive.path, entryPath: '' }, downloadableArchive: true },
    );
  }
  return { nodes, meta: metas };
}
