/**
 * lsp 域 api 面共享 DTO（纯类型，无 invoke —— 不受 api/ 白名单调用约束）。
 *
 * 从 `lspOwnershipApi.ts` 拆出：`LspExtensionMapEntryDto` 是 extension→language
 * 映射的载荷类型，由 `lspGetExtensionMap` / `lspApplySettings` 消费，与「文档
 * 所有权命令」语义无关 —— 归入通用类型文件，避免 ownership 文件职责被打糊。
 */

import type { LspRange } from '../types';

/**
 * 实现 → 接口/trait 的反向定位策略（后端 `ImplementationReverse` 逐字镜像）。
 *
 * 红线 15：策略是**插件数据**，消费侧按数据分派，不得按 `languageId` 分支。
 * - `none`：不提供反向入口（不显示一个点了没反应的按钮）
 * - `implementation`：反向 `textDocument/implementation`（gopls 双向可用）
 * - `implHeader`：`impl X for Y` 头部的 trait 名 + `definition`（rust-analyzer）
 */
export type LspImplementationReverse = 'none' | 'implementation' | 'implHeader';

/** Built-in + custom extension map 条目（后端 `lsp_get_extension_map` / `lsp_apply_settings` 载荷）。 */
export interface LspExtensionMapEntryDto {
  extension: string;
  languageId: string;
  serverName: string;
  isCustom: boolean;
  /** 插件声明的单请求超时（ms）；未声明时为 undefined。 */
  requestTimeoutMs?: number;
  /** 插件声明的反向定位策略；老后端载荷缺字段时按 `none` 处理。 */
  implementationReverse?: LspImplementationReverse;
}

/**
 * 服务器自述的导航能力（`lsp_server_capabilities` 载荷，布尔投影）。
 *
 * 只回布尔而不是原始 `capabilities`：UI 只需要门控（gutter 图标 / 层次视图可用性），
 * 而 LSP 能力字段是未归一的 `boolean | { … }` 联合 —— 后端已归一，消费侧只认布尔。
 */
export interface LspServerNavigationCapabilitiesDto {
  /** `textDocument/implementation` 可用（`implementationProvider`）。 */
  implementation: boolean;
  /** `textDocument/prepareTypeHierarchy` 可用（`typeHierarchyProvider`）。 */
  typeHierarchy: boolean;
}

/**
 * 外部根分类（后端 `ExternalRootKind` 逐字镜像，serde camelCase）。
 *
 * 探针字段本身不进任何 DTO：前端只消费解析后的根快照。
 */
export type LspExternalRootKind = 'sdkStdlib' | 'dependencyCache' | 'archive';

/** 一条已注册外部根（`lsp_external_roots` 快照的条目）。 */
export interface LspExternalRootDto {
  kind: LspExternalRootKind;
  label: string;
  /** 目标环境内路径串（Local/WSL/SSH 各自语义，不互译）。 */
  path: string;
  languageId: string;
  /** 路径存在为 true；带 hint 的缺失根为 false。 */
  available: boolean;
  /** 不可用时的可操作提示（仅 available=false 时出现）。 */
  hint?: string;
}

/** 外部根快照（`lsp_external_roots` 载荷）：根表 + 依赖条目表。 */
export interface LspExternalRootSnapshotDto {
  projectPath: string;
  languageId: string;
  roots: LspExternalRootDto[];
  entries: LspExternalRootDto[];
}

/** 外部根文件列举结果（`lsp_list_external_root_files` 载荷）。 */
export interface LspExternalRootListingDto {
  /** 目标环境内绝对路径（已按插件扩展名过滤、排序）。 */
  files: string[];
  /** 子目录绝对路径（文件树展开用）。 */
  dirs: string[];
  /** Archive 根在 `subpath` 下的子目录（条目相对路径串，`/` 分隔）。 */
  archiveDirs: string[];
  /** Archive 根在 `subpath` 下命中扩展名过滤的条目（相对路径串）。 */
  archiveFiles: string[];
  /** 该归档内是否存在命中源码扩展名的条目（`false` = 二进制 jar，无源码可看）。 */
  archiveHasSources: boolean;
  /**
   * 条目实际来源的归档路径（有 sibling `-sources.jar` 时是它，否则同请求路径）。
   *
   * 仅作元数据（后端 `effective_archive` 的回报）；**不得**用于生成树节点 id 或 tab
   * 的 archive locator —— locator 必须锚定树上可见的二进制 jar / src.zip。
   */
  archiveSourcePath?: string | null;
  /**
   * 缺源码的二进制 jar（行尾显示下载图标）：`path` + `sourcesName`（hover 提示用）。
   * 不在 `archiveContainers` 里（那些是有 sibling 源码 jar、可展开的）。
   */
  downloadableArchives?: Array<{ path: string; sourcesName: string }>;
  /**
   * 本身是**可浏览归档**的文件（如 Maven 仓库里的 `.jar`，绝对路径）。
   *
   * 与 `files` 互斥：这些不是源码叶子，而是「可展开的库」（IDEA 的 jar 模型）。
   */
  archiveContainers: string[];
  /** 任一上限触发截断。 */
  truncated: boolean;
}

/** 源码下载结果（`lsp_download_archive_sources` 载荷）。 */
export interface LspSourceDownloadOutcomeDto {
  /** 源码归档的绝对路径（目标环境语义，与二进制 jar 同目录）。 */
  path: string;
  /** 已存在直接复用（未发起网络请求）。 */
  reused: boolean;
}

/** 归档条目读取结果（`lsp_read_external_archive_entry` 载荷）。 */
export interface LspArchiveEntryContentDto {
  /** 落盘后的真实文件绝对路径（与定义跳转打开的是同一身份）。 */
  path: string;
  content: string;
  size: number;
  isBinary: boolean;
}

/** 一个可定位的 workspace 符号（后端已归一，只含有 uri + range 的项）。 */
export interface LspWorkspaceSymbolDto {
  name: string;
  /** LSP `SymbolKind`（缺失按 0 处理）。 */
  kind: number;
  /** 容器名（类 / 模块 / 命名空间），用于区分同名符号。 */
  containerName?: string;
  /** 目标文档 URI（`file://` 或 `jdt://`，原样保留）。 */
  uri: string;
  /** 符号范围（0-based）。 */
  range: LspRange;
}

/** `lsp_workspace_symbols` 载荷。 */
export interface LspWorkspaceSymbolResultDto {
  symbols: LspWorkspaceSymbolDto[];
  /** 有结果因不同 URI / 符号数上限被丢弃 ⇒ 应提示收窄 query。 */
  truncated: boolean;
}
