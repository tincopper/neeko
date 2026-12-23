/**
 * 根目录初始扫描深度（S4 调整 3→2）：第三层走懒加载，
 * 初始 read_dir_tree 成本减半，展开体验由目录桶懒加载兜住。
 */
export const DEFAULT_TREE_DEPTH = 2;

import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

/** 目录内容的加载状态：`loading` 中重复请求幂等合并；`error` 保留旧内容可重试 */
export type DirLoadState = 'idle' | 'loading' | 'loaded' | 'error';

export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  children: FileNode[];
  /**
   * 被 .gitignore 忽略（S5 退役 ignored_files 数组：灰显标记由后端读层原生标注，
   * ignored 目录保留节点但不递归 children）。
   */
  ignored?: boolean;
}

/**
 * 目录树读取结果（后端 `read_dir_tree` 返回）：节点 + 截断语义。
 *
 * `truncated` = 本次读取中任意层超过单层条目上限（`MAX_DIR_ENTRIES`，红线 4
 * 单次 JSON ≤ 2MB）被截断；消费侧据此区分「确实只有这些条目」与「被上限截断」。
 */
export interface DirTreeResult {
  nodes: FileNode[];
  truncated: boolean;
}

/**
 * 文件树节点的 git 主导状态词表（与 gitFileDecoration 的展示优先级链共用同一词表）。
 */
export type FileTreeGitStatus =
  | 'conflict'
  | 'deleted'
  | 'modified'
  | 'renamed'
  | 'untracked'
  | 'added';

/**
 * 文件树视图节点：FileNode（文件系统事实）+ 投影字段（git 状态 + 逐节点视图状态）。
 *
 * 仅存在于 `buildFileTreeView` 的组装产出中；目录桶缓存内的 FileNode 不携带
 * 这些字段——桶是 fs 事实模型（由文件事件写入），投影由 git 快照 / 面板视图状态
 * 派生，两者生命周期与写入方不同，不得混写（数据与信号分离）。
 *
 * 全部视图状态（激活/选中/展开/加载/内联编辑）在组装期盖章为节点字段，
 * FileTreeRow 因此只收「节点 + 稳定回调」，渲染隔离由子树指纹统一承载
 * （S4 起为扁平行 + VirtualList 窗口化渲染）。
 */
/**
 * 外部库树行展示徽标（External Libraries 合成子树；仅展示，不参与文件身份）。
 */
export interface FileTreeExternalBadge {
  /** 库根 label（仅 tooltip 用；行上不再渲染分类徽标）。 */
  label?: string;
  /** 外部文件只读标记。 */
  readOnly?: boolean;
  /** 不可用根 / 不可展开（禁用态）。 */
  disabled?: boolean;
  /** 不可用提示（如缺 rust-src）。 */
  hint?: string;
  /** 合成顶层节点计数（External Libraries）。 */
  count?: number;
  /** 是否为 External Libraries 顶层合成节点。 */
  syntheticRoot?: boolean;
  /**
   * 文件形态但可展开（Maven 的 `.jar` 等「本身是库」的归档文件，IDEA 的 jar 模型）。
   * `is_dir` 仍为 false：点击是「打开」，展开是独立动作（见 `FileTreeRow`）。
   */
  expandable?: boolean;
  /**
   * 该 jar 行尾显示「下载源码」图标（IDEA 的 Download Sources）：**仅无源码时**出现，
   * 不额外占一行、也不需要先展开。
   */
  downloadSources?: boolean;
  /** 下载图标的 hover 提示（`Download xxx-sources.jar`；文件名由后端给）。 */
  downloadHint?: string;
  /** 正在下载源码（行内 spinner + 文案，点击被抑制）。 */
  downloading?: boolean;
}

export type FileTreeViewNode = FileNode & {
  // ── git 状态投影（S3 状态入模）────────────────────────────
  /** 主导 git 状态；无状态 / 非 git 项目为 undefined */
  git_status?: FileTreeGitStatus;
  /** 被 .gitignore 忽略且无 git 状态（灰显输入；与状态共存时状态优先） */
  is_ignored?: boolean;
  // ── 逐节点视图状态投影 ────────────────────────────────────
  /** activeFilePath 命中本节点（accent 高亮 + aria-selected） */
  is_active?: boolean;
  /** selectedPath 命中本节点（选中高亮 + 滚动定位） */
  is_selected?: boolean;
  /** 目录已展开（决定 children 是否渲染；仅目录节点携带） */
  is_expanded?: boolean;
  /** 目录内容被读层单层条目上限截断（行尾提示「已截断」；仅目录节点携带） */
  is_truncated?: boolean;
  /** 目录加载状态（loading spinner / error 重试；仅目录节点携带） */
  dir_state?: DirLoadState;
  /** 内联新建输入落在本目录（仅命中节点携带；value 每击键更新 → 指纹驱动重渲染） */
  creating_input?: { kind: 'file' | 'dir'; value: string };
  /** 内联重命名命中本节点（行替换为输入框；仅命中节点携带） */
  renaming_name?: string;
  /** 外部库行展示徽标（仅 External Libraries 合成子树携带）。 */
  external?: FileTreeExternalBadge;
};

/**
 * 外部文件来源标识（外部根注册表快照分类结果）：仅用于展示（页签徽标 / 头部 chip /
 * 面包屑根段），不参与文件身份（身份仍走 FileRef，红线 12）。
 */
export interface FileOrigin {
  /** 外部根分类（与后端 `ExternalRootKind` 一致）。 */
  kind: 'sdkStdlib' | 'dependencyCache' | 'archive';
  /** 展示名（GOROOT / Module Cache / rust stdlib / JDK Sources 等）。 */
  label: string;
  /** 命中的外部根路径（目标环境内绝对路径，tooltip 用）。 */
  rootPath: string;
}

/**
 * 归档源码的定位地址（External Libraries 树定位用，**不是**文件身份）。
 *
 * `archivePath` 是树上**用户可见**的归档节点路径（JDK `src.zip` 或 Maven binary jar）；
 * `entryPath` 是相对该归档根的条目路径。读取时后端仍用 `effective_archive` 选择同目录
 * `-sources.jar`，因此 locator 不得指向隐藏的 source jar。
 */
export interface ExternalArchiveLocator {
  archivePath: string;
  entryPath: string;
}

export interface FileContent {
  path: string;
  content: string;
  size: number;
  is_binary: boolean;
}

export interface FileTab {
  id: string;
  /**
   * 所属 Workspace 地址（由统一 `Tab.scope.session` 透传）—— **身份的唯一来源**。
   * 项目身份是它的投影（`workspace.projectId`），不再单独持 `projectId`（同一 tab
   * 不允许两种身份表示）。
   */
  workspace: WorkspaceSession;
  filePath: string;
  fileName: string;
  /** 回写快照（C2）：非受控编辑器空闲 / 卸载 / 保存前才同步。 */
  content: FileContent;
  isDirty: boolean;
  /** 已保存基线（C2）；缺省走 `savedBaselineOf`。 */
  savedContent?: string;
  /** 外部写入计数（C2）：编辑器回写不递增。 */
  contentRevision?: number;
  initialPreviewMode?: 'preview' | 'source';
  isUntitled?: boolean;
  untitledName?: string;
  /** 只读 tab（如 LSP 跳转打开的项目外定义文件）：不可编辑。 */
  readOnly?: boolean;
  /** LSP 虚拟文档 uri（如 jdtls 的 `jdt://` 类文件）；语义见 FileTabData.virtualUri。 */
  virtualUri?: string;
  /** 外部文件来源标识（仅展示；项目内文件无此字段）。 */
  origin?: FileOrigin;
  /** 归档源码定位地址（External Libraries 树定位用；仅归档叶子有）。 */
  externalArchive?: ExternalArchiveLocator;
}

export interface FileChangedEvent {
  /** 变更所属Workspace（主仓或某 worktree）；路径是相对**该单元工作树根**的 */
  workspace_key: string;
  project_id: string;
  paths: string[];
}

export interface FileTreeChangedEvent {
  /** 变更所属Workspace；dirs 相对该单元工作树根 */
  workspace_key: string;
  project_id: string;
  /**
   * 受影响的目录相对路径集合（'' 表示项目根）。
   * 非空：前端只需重载命中这些路径的已展开目录缓存（S2-2 定向刷新）；
   * 空 / 缺失（旧后端）：变更范围未知，退回全树刷新兜底。
   */
  dirs?: string[];
}
