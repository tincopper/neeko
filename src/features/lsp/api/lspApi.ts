import { invoke } from '@tauri-apps/api/core';

import type { FileContent } from '@/shared/types';
import { LSP_IPC_ERROR_PREFIX } from '@/shared/utils/errorReporting';
import { tagIpcError } from '@/shared/utils/ipcError';

import type {
  LspAttemptOutcome,
  LspServerInfo,
  LspServerLogEntry,
  LspSessionInfo,
  ProjectLanguageProfile,
} from '../types';

import type { LspExtensionMapEntryDto, LspServerNavigationCapabilitiesDto } from './lspApiTypes';

export type { LspAttemptOutcome, LspServerInfo, LspServerLogEntry };

/**
 * LSP IPC 失败的统一包装：错误带 `[lsp-ipc] <command>` 前缀。
 *
 * 两个目的：
 * - **归属**：未处理 rejection 的日志能看出是哪个命令失败（裸字符串无法归因）；
 * - **不重复提示**：该域的用户可见面是状态栏 chip + View Logs（后端 `lsp-session`
 *   error 事件驱动）；全局 toast 再报一次就是同一条失败的两个提示
 *   （2026-12-02 真机：`Frontend Error` 与 `LSP Connection Error` 内容逐字相同）。
 *   前缀由 `errorReporting.isLogOnlyError` 消费（日志保留，不弹 toast）。
 *
 * 本函数**不含逻辑**：拼装与归一化在 `shared/utils/ipcError.tagIpcError`（可复用），
 * 前缀是 `errorReporting` 的具名策略常量（单一源）。
 */
function lspInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(command, args).catch((err: unknown) => {
    throw tagIpcError(LSP_IPC_ERROR_PREFIX, command, err);
  });
}

export function lspRequest(
  projectPath: string,
  languageId: string,
  method: string,
  // biome-ignore lint/suspicious/noExplicitAny: LSP params are dynamic
  params: any,
): Promise<any> {
  return lspInvoke('lsp_request', {
    projectPath,
    languageId,
    method,
    params,
  });
}

export function lspNotification(
  projectPath: string,
  languageId: string,
  method: string,
  // biome-ignore lint/suspicious/noExplicitAny: LSP params are dynamic
  params: any,
): Promise<void> {
  return lspInvoke('lsp_notification', {
    projectPath,
    languageId,
    method,
    params,
  });
}

export function lspCloseSession(projectPath: string, languageId: string): Promise<void> {
  return lspInvoke('lsp_close_session', {
    projectPath,
    languageId,
  });
}

export function lspListSessions(): Promise<LspSessionInfo[]> {
  return lspInvoke('lsp_list_sessions');
}

export function lspRestartSession(
  projectPath: string,
  languageId: string,
): Promise<LspSessionInfo> {
  return lspInvoke('lsp_restart_session', {
    projectPath,
    languageId,
  });
}

export function lspStopSession(projectPath: string, languageId: string): Promise<void> {
  return lspInvoke('lsp_stop_session', {
    projectPath,
    languageId,
  });
}

/** Version / commit / date + memory snapshot for the per-server submenu footer. */
export function lspGetServerInfo(projectPath: string, languageId: string): Promise<LspServerInfo> {
  return lspInvoke('lsp_get_server_info', {
    projectPath,
    languageId,
  });
}

/** Recent stderr log lines for Console View Logs. */
export function lspGetServerLogs(
  projectPath: string,
  languageId: string,
  limit?: number,
): Promise<LspServerLogEntry[]> {
  return lspInvoke('lsp_get_server_logs', {
    projectPath,
    languageId,
    limit: limit ?? null,
  });
}

/** Restart every active LSP session for a project. */
export function lspRestartAllSessions(projectPath: string): Promise<void> {
  return lspInvoke('lsp_restart_all_sessions', { projectPath });
}

/** Stop every active LSP session for a project. */
export function lspStopAllSessions(projectPath: string): Promise<void> {
  return lspInvoke('lsp_stop_all_sessions', { projectPath });
}

export interface LspGoToDefinitionResult {
  lspResult: unknown;
  fileContent: string | null;
}

/**
 * Optimized go-to-definition with preloaded target content.
 *
 * `probe` marks best-effort decoration lookups (the Cmd/Ctrl+hover
 * link-highlight): probes are single-flight among themselves on the backend
 * but can never cancel an explicit jump. Defaults to `false` (user jump).
 */
export function lspGoToDefinition(
  projectPath: string,
  languageId: string,
  uri: string,
  line: number,
  character: number,
  probe = false,
): Promise<LspGoToDefinitionResult | null> {
  return lspInvoke<LspGoToDefinitionResult | null>('lsp_go_to_definition', {
    projectPath,
    languageId,
    uri,
    line,
    character,
    probe,
  });
}

/**
 * Go to the implementations of the symbol at a position (`textDocument/implementation`).
 *
 * 返回形态与 {@link lspGoToDefinition} 相同（`lspResult` + 预读 `fileContent`）：两者在
 * 后端走同一条「归一 → preauth 记账 → 首目标预读」路径。因此项目外的实现目标（依赖源码 /
 * `jdt://` 虚拟 uri）同样可读（红线 8）。
 *
 * **不得**用通用 `lspRequest` 代替：那条通道不记账，项目外目标会被路径校验静默拒绝。
 */
export function lspGoToImplementation(
  projectPath: string,
  languageId: string,
  uri: string,
  line: number,
  character: number,
): Promise<LspGoToDefinitionResult | null> {
  return lspInvoke<LspGoToDefinitionResult | null>('lsp_go_to_implementation', {
    projectPath,
    languageId,
    uri,
    line,
    character,
  });
}

/**
 * 服务器自述的导航能力（布尔投影）。
 *
 * 无会话 / 缺字段时后端返回 `{ implementation: false, typeHierarchy: false }` 而**不抛错**：
 * 消费侧语义是「该能力不可用」（门控），不是一次失败。读会话缓存的 `initialize` 结果，
 * 不唤醒服务器。
 */
export function lspServerCapabilities(
  projectPath: string,
  languageId: string,
): Promise<LspServerNavigationCapabilitiesDto> {
  return lspInvoke<LspServerNavigationCapabilitiesDto>('lsp_server_capabilities', {
    projectPath,
    languageId,
  });
}

/** Detect languages from root markers; also activates project profile on the backend. */
export function lspDetectProjectProfile(projectPath: string): Promise<ProjectLanguageProfile> {
  return lspInvoke<ProjectLanguageProfile>('lsp_detect_project_profile', { projectPath });
}

/**
 * Soft-warm: check if language server binary is available in the project's
 * environment (Local / WSL / SSH). Does not spawn the server.
 */
export function lspCheckServerInstalled(
  languageId: string,
  projectPath?: string | null,
): Promise<boolean> {
  return lspInvoke<boolean>('lsp_check_server_installed', {
    languageId,
    projectPath: projectPath ?? null,
  });
}

/**
 * Resolve language id for a file path from the live backend plugin registry
 * (custom servers override built-ins by extension).
 */
export function lspResolveLanguage(filePath: string): Promise<string | null> {
  return lspInvoke<string | null>('lsp_resolve_language', { filePath });
}

/** Built-in + custom extension map from the live backend registry. */
export function lspGetExtensionMap(): Promise<LspExtensionMapEntryDto[]> {
  return lspInvoke<LspExtensionMapEntryDto[]>('lsp_get_extension_map');
}

export interface LspExtensionConflictDto {
  extension: string;
  winnerLanguageId: string;
  displacedLanguageIds: string[];
}

/** Extensions claimed by more than one server (winner = last registration). */
export function lspGetExtensionConflicts(): Promise<LspExtensionConflictDto[]> {
  return lspInvoke<LspExtensionConflictDto[]>('lsp_get_extension_conflicts');
}

/** Reload LSP settings from config.json into the backend registry. */
export function lspApplySettings(): Promise<LspExtensionMapEntryDto[]> {
  return lspInvoke<LspExtensionMapEntryDto[]>('lsp_apply_settings');
}

/**
 * 把设置变更推送给**受影响的**活跃会话（`workspace/didChangeConfiguration`）。
 *
 * 返回收到推送的会话数：`> 0` = 已热更新；`0` = 没有活跃会话受影响（改动会在
 * 下次会话创建时生效，不需要用户手动重启 —— 但 UI 仍应如实说明）。
 *
 * 收件人判定是后端数据驱动的（变更键 vs 该语言生效设置），前端不按语言分流。
 */
export function lspPushSettingsChange(
  projectPath: string,
  changed: Record<string, unknown>,
): Promise<number> {
  return lspInvoke<number>('lsp_push_settings_change', { projectPath, changed });
}

/**
 * Read a file that was returned as a definition target (pre-authorized by the
 * backend when the definition response was served). Required for targets that
 * live outside the project root, which `read_file_content` refuses to serve.
 */
export function lspReadPreauthorizedFile(
  projectPath: string,
  languageId: string,
  uri: string,
): Promise<FileContent> {
  return lspInvoke<FileContent>('lsp_read_preauthorized_file', {
    projectPath,
    languageId,
    uri,
  });
}

/**
 * Fetch jdtls class-file content (attached source or decompiled) for a
 * `jdt://` definition target (JDK / dependency symbols). Authorization mirrors
 * `lsp_read_preauthorized_file`: the backend only serves uris that appeared in
 * this session's most recent definition response.
 */
export function lspReadClassFileContents(
  projectPath: string,
  languageId: string,
  uri: string,
): Promise<{ content: string }> {
  return lspInvoke<{ content: string }>('lsp_read_class_file_contents', {
    projectPath,
    languageId,
    uri,
  });
}

/**
 * 下载并校验 java-debug 插件 bundle（JDTLS 后端 B' 的前置）。
 *
 * 幂等；返回 jar 的绝对路径。下载完成后需**重启该项目的 Java 语言服务器会话**才会
 * 生效（`bundles` 在会话创建时求值）。
 */
export function ensureJavaDebugBundle(): Promise<string> {
  return lspInvoke<string>('java_debug_ensure_bundle');
}
