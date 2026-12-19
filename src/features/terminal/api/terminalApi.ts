import { invoke } from '@tauri-apps/api/core';

import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

/** Mirrors the Rust crate::terminal::types::TerminalSession struct */
export interface TerminalSession {
  id: string;
  pid: number | null;
  status: 'Idle' | 'Running' | 'Failed';
  history: string[];
  agent: {
    id: string;
    name: string;
    command: string;
    args: string[];
    env: Record<string, string>;
    icon: string | null;
    enabled: boolean;
    skill_path?: string | null;
    prompt_args?: string[] | null;
    post_prompt_args?: string[] | null;
    is_builtin?: boolean;
  } | null;
}

/**
 * `create_terminal_session` 的可选载荷。
 *
 * 收成对象而不是位置参数：四个可选字段里 WSL / SSH 只用 `agentId`，位置参数会退化成
 * `(session, cols, rows, null, null, null, agentId)` —— 加字段就错位，且读不出意图。
 */
export interface CreateTerminalOptions {
  /** shell 覆盖（仅本地；WSL / SSH 由远端决定）。 */
  shell?: string | null;
  /** Workspace 内子目录覆盖（交互终端不传）。 */
  workingDir?: string | null;
  /** 任务命令（有值 = 任务终端，主题准备据此跳过）。 */
  command?: string | null;
  /**
   * 这条终端跑哪个 agent（`null` = 纯 shell）。
   *
   * **显式字段**，不从 `command` 字符串反推：反推会覆盖它本不覆盖的情况
   * （`ChatLaunch::inprocess` 的教训）。live-sessions 的会话行图标与占位标题取自它。
   */
  agentId?: string | null;
  /**
   * 纯 shell 恢复时的旧 `sessionId`：后端据此读净化日志并在建 PTY 阶段回放。
   * `null` = 新建会话 / agent TUI（后端不落盘、不回放）。
   */
  resumeFrom?: string | null;
}

/**
 * Create a terminal session addressed by Workspace.
 *
 * 运行根（cwd）由后端从 `workspace` 派生：缺省 = 工作树根 / 项目根；`workingDir`
 * 为可选的 Workspace 内子目录覆盖（交互终端不传）。
 */
export function createTerminalSession(
  workspace: WorkspaceSession,
  cols: number,
  rows: number,
  options: CreateTerminalOptions = {},
): Promise<TerminalSession> {
  return invoke<TerminalSession>('create_terminal_session', {
    workspace,
    cols,
    rows,
    shell: options.shell ?? null,
    workingDir: options.workingDir ?? null,
    command: options.command ?? null,
    agentId: options.agentId ?? null,
    resumeFrom: options.resumeFrom ?? null,
  });
}

/**
 * 切换会话的**分离态**：`true` = 后台运行（tab 关了但进程继续跑），`false` = 接回界面。
 *
 * 分离后没有消费者，照常背压会把 PTY 写入堵死（后台 agent 冻住）—— 所以后端在分离态
 * 只保留尾部输出、丢掉最旧的字节。接回时恢复正常背压。
 *
 * 返回值同时是**存活探针**：`false` = 这个会话已经不在跑了。
 */
export function detachTerminalSession(sessionId: string, detached: boolean): Promise<boolean> {
  return invoke<boolean>('detach_terminal_session', { sessionId, detached });
}

/**
 * 让会话里的 TUI 整屏重绘（接回既有会话 / 重建模拟器之后调）。
 *
 * 后端做 SIGWINCH 双跳：先把 PTY 置为 `(cols, rows)`（第一跳同步生效），再改到多一行、
 * 再改回 —— 内核只在尺寸真的变化时才投递 SIGWINCH，所以同尺寸 resize 逼不出重绘。
 * 后两跳在后台完成，命令立即返回；期间同尺寸的显式 resize 会被后端吸收（不打断序列）。
 */
export function repaintTerminalSession(
  sessionId: string,
  cols: number,
  rows: number,
): Promise<void> {
  return invoke<void>('repaint_terminal_session', { sessionId, cols, rows });
}

export function closeTerminalSession(sessionId: string): Promise<void> {
  return invoke<void>('close_terminal_session', { sessionId });
}

export function resizeTerminal(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke<void>('resize_terminal', { sessionId, cols, rows });
}

/**
 * Pulls all buffered terminal output for a session as raw bytes (credit-pull
 * protocol). Backend returns a binary `tauri::ipc::Response` — zero JSON
 * serialization overhead; empty ArrayBuffer means "queue drained".
 */
export function drainTerminal(sessionId: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('terminal_drain', { sessionId });
}

/**
 * Long-poll drain: 无数据时后端挂起至数据到达/超时（而非立即返回空）。
 * 会话已关闭/不存在时后端返回 NotFound（reject）。二进制响应，零 JSON。
 */
export function drainTerminalWait(sessionId: string, timeoutMs: number): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('terminal_drain_wait', { sessionId, timeoutMs });
}

/**
 * 多路复用 long-poll drain（T8）：一次 IPC 等待多个会话的积压输出/关闭/超时。
 *
 * `backgroundIds` 是其中的**隐藏**会话（`backgroundIds ⊆ sessionIds`，tab 开着但没显示）。
 * 隐藏会话的输出同样一个字节都不能丢 —— xterm 的屏幕是对完整字节流的 fold，agent TUI 只做
 * 差量重绘。可见性只调时延：后端对隐藏会话按时延预算批量放行，而不是来一帧返回一次。
 * 返回二进制帧：`[u32 id_len][id utf8][u32 data_len|0xFFFFFFFF][data]`（小端）。
 */
export function drainTerminalWaitMulti(
  sessionIds: string[],
  backgroundIds: string[],
  timeoutMs: number,
): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('terminal_drain_wait_multi', {
    sessionIds,
    backgroundIds,
    timeoutMs,
  });
}

/** 唤醒挂起的多路复用 long-poll，让循环以最新请求集合立即重启。 */
export function wakeTerminalDrainMultiplex(): Promise<void> {
  return invoke<void>('terminal_drain_multi_wake');
}
