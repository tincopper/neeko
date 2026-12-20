import { invoke } from '@tauri-apps/api/core';

import type { FileContent } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { AcceptedAttempt, DebugAttemptDto, DebugRequest } from '../debug/operationContracts';
import type {
  BreakpointEntry,
  BreakpointSpec,
  DapSessionInfo,
  EntryPoint,
  JavaDebugStartResult,
  JavaJdtlsTarget,
  LaunchConfig,
  StackFrameDto,
  VariableDto,
} from '../types';

export function debugStart(request: DebugRequest): Promise<AcceptedAttempt> {
  return invoke<AcceptedAttempt>('debug_start', { request });
}

export function debugRetry(requestId: string): Promise<AcceptedAttempt> {
  return invoke<AcceptedAttempt>('debug_retry', { requestId });
}

export function debugCancel(attemptId: string): Promise<DebugAttemptDto> {
  return invoke<DebugAttemptDto>('debug_cancel', { attemptId });
}

export function debugListAttempts(projectId: string): Promise<DebugAttemptDto[]> {
  return invoke<DebugAttemptDto[]>('debug_list_attempts', { projectId });
}

export function dapListConfigs(
  projectId: ProjectId,
  worktreePath: string | null,
): Promise<LaunchConfig[]> {
  return invoke<LaunchConfig[]>('dap_list_configs', { projectId, worktreePath });
}

export function dapSaveConfigs(
  projectId: ProjectId,
  worktreePath: string | null,
  configurations: LaunchConfig[],
): Promise<void> {
  return invoke('dap_save_configs', { projectId, worktreePath, configurations });
}

export function dapDiscoverEntries(
  projectId: ProjectId,
  worktreePath: string | null,
): Promise<EntryPoint[]> {
  return invoke<EntryPoint[]>('dap_discover_entries', { projectId, worktreePath });
}

/** `worktreePath` = 执行单元根（激活 worktree / 项目根；无 worktree 传 null）。
 *  后端据此派生 cwd 校验基准、适配器 workspace、`${workspaceFolder}` 与 launch.json 读取根。 */
export function dapStartSession(
  projectId: ProjectId,
  worktreePath: string | null,
  configName?: string | null,
  currentFile?: string | null,
): Promise<DapSessionInfo> {
  return invoke<DapSessionInfo>('dap_start_session', {
    projectId,
    worktreePath,
    configName: configName ?? null,
    currentFile: currentFile ?? null,
  });
}

export function dapStartSessionConfig(
  projectId: ProjectId,
  worktreePath: string | null,
  config: LaunchConfig,
): Promise<DapSessionInfo> {
  return invoke<DapSessionInfo>('dap_start_session_config', { projectId, worktreePath, config });
}

export function dapStopSession(sessionId: string): Promise<void> {
  return invoke('dap_stop_session', { sessionId });
}

export function dapListSessions(projectId: ProjectId): Promise<DapSessionInfo[]> {
  return invoke<DapSessionInfo[]>('dap_list_sessions', { projectId });
}

export function dapSetBreakpoints(
  projectId: ProjectId,
  filePath: string,
  breakpoints: BreakpointEntry[],
): Promise<BreakpointSpec[]> {
  return invoke<BreakpointSpec[]>('dap_set_breakpoints', {
    projectId,
    filePath,
    breakpoints,
  });
}

export function dapGetBreakpoints(projectId: ProjectId): Promise<BreakpointSpec[]> {
  return invoke<BreakpointSpec[]>('dap_get_breakpoints', { projectId });
}

/** 全局静音开关（per-project 单 bool；后端持久化进 breakpoints.json）。 */
export function dapSetBreakpointsMuted(projectId: ProjectId, muted: boolean): Promise<void> {
  return invoke('dap_set_breakpoints_muted', { projectId, muted });
}

/** 读全局静音（loadBreakpoints 时与列表同取）。 */
export function dapGetBreakpointsMuted(projectId: ProjectId): Promise<boolean> {
  return invoke<boolean>('dap_get_breakpoints_muted', { projectId });
}

export function dapControl(sessionId: string, action: string): Promise<void> {
  return invoke('dap_control', { sessionId, action });
}

export function dapStackTrace(sessionId: string): Promise<StackFrameDto[]> {
  return invoke<StackFrameDto[]>('dap_stack_trace', { sessionId });
}

/**
 * Fetch the source content behind a DAP `sourceReference` — adapters that keep
 * sources off-disk (remote debuggees, debuggee-provided sources).
 */
export function dapSourceContent(sessionId: string, sourceReference: number): Promise<string> {
  return invoke<string>('dap_source_content', { sessionId, sourceReference });
}

/**
 * Read the source of a stack frame that lives outside the project root
 * (third-party / stdlib code), read-only. Authorized only while the session is
 * stopped at that exact frame path.
 */
export function dapReadExternalSource(
  projectId: ProjectId,
  sessionId: string,
  path: string,
): Promise<FileContent> {
  return invoke<FileContent>('dap_read_external_source', { projectId, sessionId, path });
}

export function dapVariables(sessionId: string, frameId: number): Promise<VariableDto[]> {
  return invoke<VariableDto[]>('dap_variables', { sessionId, frameId });
}

export function dapVariablesByReference(
  sessionId: string,
  variablesReference: number,
): Promise<VariableDto[]> {
  return invoke<VariableDto[]>('dap_variables_by_reference', {
    sessionId,
    variablesReference,
  });
}

export function dapEvaluate(
  sessionId: string,
  expression: string,
  frameId?: number | null,
): Promise<string> {
  return invoke<string>('dap_evaluate', {
    sessionId,
    expression,
    frameId: frameId ?? null,
  });
}

export function dapCheckAdapter(projectId: ProjectId, adapterType: string): Promise<boolean> {
  return invoke<boolean>('dap_check_adapter', { projectId, adapterType });
}

/** B'（JDTLS 后端）：能力探测 → 直连 JDTLS 内 DAP 端口 → launch。
 *
 *  结果三态（session / warming / unavailable）**不含自动换引擎**：不可用时由调用方
 *  按 `staticallyDetectable` 决定"一次性询问改用 Host"还是"报错 + 显式入口"。 */
export function debugJavaStart(
  projectId: ProjectId,
  worktreePath: string | null,
  target: JavaJdtlsTarget,
): Promise<JavaDebugStartResult> {
  return invoke<JavaDebugStartResult>('debug_java_start', { projectId, worktreePath, target });
}
