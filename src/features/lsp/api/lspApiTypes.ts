/**
 * lsp 域 api 面共享 DTO（纯类型，无 invoke —— 不受 api/ 白名单调用约束）。
 *
 * 从 `lspOwnershipApi.ts` 拆出：`LspExtensionMapEntryDto` 是 extension→language
 * 映射的载荷类型，由 `lspGetExtensionMap` / `lspApplySettings` 消费，与「文档
 * 所有权命令」语义无关 —— 归入通用类型文件，避免 ownership 文件职责被打糊。
 */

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
