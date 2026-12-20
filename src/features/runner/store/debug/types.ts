import type { UnlistenFn } from '@tauri-apps/api/event';
import type { StateCreator } from 'zustand';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import type {
  AcceptedAttempt,
  DebugAttemptDto,
  DebugRequest,
} from '../../debug/operationContracts';
import type { StopLocation } from '../../stopLocation';
import type {
  BreakpointEntry,
  BreakpointSpec,
  ConsoleLine,
  DapSessionInfo,
  DebugPanelTab,
  EntryPoint,
  LaunchConfig,
  StackFrameDto,
  VariableDto,
} from '../../types';

import type { StopGeneration } from './stopGeneration';

/**
 * Debug 面板**内部**状态：页签。可见性不属于这里 —— 它归 `shared/store/bottomPanelStore`
 * 的槽位（`'debug'`），按项目记忆，互斥由槽位结构保证。
 */
export interface DebugPanelSlice {
  panelTab: DebugPanelTab;
  setPanelTab: (tab: DebugPanelTab) => void;
  /**
   * 确保态（**尊重用户否决位**）：让 `projectId` 的底部槽位占用 debug。
   *
   * 只用于**数据流回放**（例如 DAP stdout/stderr 到达）—— 用户关掉过就必须让步，否则
   * 后台还在吐输出的会话会把面板一条条重新抢回来（症状 2）。新起点用 `beginFlow`。
   */
  openPanel: (projectId: ProjectId, tab?: DebugPanelTab) => void;
  /**
   * 新起点：用户刚发起了一件会产生输出的事（启动/重跑 Debug、adapter 缺失、launch 失败）。
   * 解除否决位并打开。
   */
  beginFlow: (projectId: ProjectId, tab?: DebugPanelTab) => void;
  /** 关闭 debug 面板（仅当该项目的占用者就是 debug）。 */
  closePanel: (projectId: ProjectId) => void;
  /** 翻转态：仅绑定用户显式动作（状态栏 item / 关闭按钮）。 */
  togglePanel: (projectId: ProjectId) => void;
}

export type DebugOperationKind = 'native-test' | 'native-main' | 'config' | 'jdtls';

/** Frontend metadata retained for one admitted backend debug operation. */
export interface PendingDebugOperation {
  requestId: string;
  attemptId: string | null;
  projectId: ProjectId;
  label: string;
  originSource: string | null;
  submissionKey: string | null;
  kind: DebugOperationKind;
  startLogged: boolean;
  buildStarted: boolean;
  retrying?: boolean;
}

export interface StartOperationOptions {
  buildLabel?: string;
  originSource?: string | null;
  submissionKey?: string | null;
  reset?: boolean;
}

export interface DebugLaunchIntent {
  projectId: ProjectId;
  label: string;
  kind: DebugOperationKind;
}

/** All state that follows a DAP session lives in this record. */
export interface DebugSessionRecord {
  info: DapSessionInfo;
  createdSeq: number;
  /** Backend operation identity; null for legacy/hydrated sessions. */
  requestId: string | null;
  attemptId: string | null;
  /**
   * 会话的**发起源文件**（项目相对 / 绝对路径，语言模块给出）。
   *
   * 切换会话时若没有停点帧（main 会话 `stopOnEntry: false`，运行中永远没有帧），
   * 就用它把编辑器带回「这条会话是从哪开始调试的」——否则切到 main 会话看不到任何变化。
   * 有帧时不用它：停点位置才是用户要看的行。
   */
  originSource: string | null;
  /**
   * 调试提交身份（目标 key，如 `project|lang|file|testCase`）。
   * 同一 key 已有 live 会话时重复提交排队等待其结束 —— 一次运行只跑一次，不覆盖上一轮记录。
   */
  submissionKey: string | null;
  frames: StackFrameDto[];
  variables: VariableDto[];
  selectedFrameId: number | null;
  location: StopLocation | null;
  locationSeq: number;
  generation: StopGeneration | null;
  childrenByRef: Record<number, VariableDto[]>;
  expandedRefs: Record<number, boolean>;
  loadingRefs: Record<number, boolean>;
  varErrors: Record<number, string>;
  consoleLines: ConsoleLine[];
  error: string | null;
  lastLaunch: DebugLaunchIntent | null;
}

/** 无头构建/启动期的进度态（不确定进度条 + 已用时间）。 */
export interface DebugLaunchProgress {
  label: string;
  startedAt: number;
}

export interface DebugConsoleSlice {
  /** Diagnostics emitted before a DAP session has an identity. */
  projectDiagnostics: Record<string, ConsoleLine[]>;
  /** Project-level pre-session error banner; session errors live on DebugSessionRecord. */
  projectErrors: Record<string, string>;
  pendingLaunchLinesByProject: Record<string, ConsoleLine[]>;
  /** 每个项目当前的无头构建进度；key 存在即表示正在构建。 */
  buildProgressByProject: Record<string, DebugLaunchProgress | undefined>;
  beginLaunch: (projectId: ProjectId) => void;
  completeLaunch: (projectId: ProjectId, sessionId: string) => void;
  failLaunch: (projectId: ProjectId) => void;
  beginBuild: (projectId: ProjectId, label: string) => void;
  endBuild: (projectId: ProjectId) => void;
  /**
   * 清理当前项目 Debug Console 的可见输出：项目诊断 + 待并入的启动日志 + 目标会话的 consoleLines。
   * `sessionId` 缺省时取该项目当前选中会话；无选中会话时只清项目级。
   */
  clearConsole: (projectId: ProjectId, sessionId?: string | null) => void;
  pushLaunchConsole: (projectId: ProjectId, kind: ConsoleLine['kind'], text: string) => void;
  pushSessionConsole: (sessionId: string, kind: ConsoleLine['kind'], text: string) => void;
  /**
   * 会话建立前的输出（构建日志 / 启动提示）：**显式带项目**，不靠全局单槽反查归属。
   *
   * 与 `pushSessionConsole(sessionId, …)` 一起构成「输出归属」的两种合法形态 ——
   * 有 session 用 session，没有 session 用项目。不存在第三种（全局可变当前项目）。
   */
  pushConsoleFor: (projectId: ProjectId, kind: ConsoleLine['kind'], text: string) => void;
}

export interface DebugConfigSlice {
  configs: LaunchConfig[];
  entries: EntryPoint[];
  selectedConfigName: string | null;
  loadConfigs: (projectId: ProjectId) => Promise<void>;
  loadEntries: (projectId: ProjectId) => Promise<void>;
  selectConfig: (name: string | null) => void;
  saveConfigs: (projectId: ProjectId, configurations: LaunchConfig[]) => Promise<void>;
  addConfig: (projectId: ProjectId, config: LaunchConfig) => Promise<void>;
  updateConfig: (projectId: ProjectId, originalName: string, config: LaunchConfig) => Promise<void>;
  deleteConfig: (projectId: ProjectId, name: string) => Promise<void>;
}

export interface DebugSessionSlice {
  sessionsById: Record<string, DebugSessionRecord>;
  selectedSessionIdByProject: Record<string, string | null>;
  launchingProjects: Record<string, boolean>;
  /** Backend debug operation attempt snapshots (from `dap-attempt` events). */
  attemptsById: Record<string, DebugAttemptDto>;
  latestAttemptByRequest: Record<string, string>;
  attemptOrderByRequest: Record<string, number>;
  pendingAttemptByRequest: Record<string, string>;
  /** Operations admitted by this window that have not reached a session/terminal state. */
  pendingOperationsByRequest: Record<string, PendingDebugOperation>;
  setAttemptSnapshot: (attempt: DebugAttemptDto) => void;
  bindAcceptedAttempt: (requestId: string, attemptId: string) => void;
  registerPendingOperation: (operation: PendingDebugOperation) => void;
  setPendingOperationAttempt: (requestId: string, attemptId: string) => void;
  updatePendingOperation: (requestId: string, patch: Partial<PendingDebugOperation>) => void;
  clearPendingOperation: (requestId: string) => void;
  /** Project one backend attempt snapshot into sessions/console/pending state. */
  applyAttemptEvent: (attempt: DebugAttemptDto, source?: 'event' | 'hydrate' | 'response') => void;
  hydrateAttempts: (projectId: ProjectId) => Promise<void>;
  startOperation: (
    request: DebugRequest,
    opts?: StartOperationOptions,
  ) => Promise<AcceptedAttempt | null>;
  startJavaOperation: (
    request: DebugRequest,
    opts?: StartOperationOptions,
  ) => Promise<import('../../debug/operationContracts').JavaDebugStartResponse | null>;
  /**
   * 会话建立前到达的终态事件（`sessionId → true`）。
   * 快速退出的测试进程可能在 attempt 事件/会话注册前就发完 `exited`/`terminated`；
   * 先记墓碑，`registerSession` 消费后把会话落成终态，避免 UI 永远 Running。
   */
  earlyTerminalSessionIds: Record<string, true>;
  selectSession: (sessionId: string) => void;
  registerSession: (
    info: DapSessionInfo,
    select?: boolean,
    originSource?: string | null,
    panelFlow?: 'beginFlow' | 'openPanel',
    submissionKey?: string | null,
    operation?: { requestId: string; attemptId: string } | null,
  ) => DebugSessionRecord;
  sessionForId: (sessionId: string) => DebugSessionRecord | null;
  lastLaunchFor: (sessionId: string) => DebugLaunchIntent | null;
  setLastLaunch: (intent: DebugLaunchIntent | null, sessionId?: string) => void;
  rerun: (projectId: ProjectId, sessionId?: string) => Promise<void>;
  start: (
    projectId: ProjectId,
    currentFile?: string | null,
    workspace?: import('@/shared/utils/workspaceRef').WorkspaceSession,
  ) => Promise<void>;
  startWithConfig: (
    projectId: ProjectId,
    config: LaunchConfig,
    opts?: {
      reset?: boolean;
      /** 会话发起源文件（语言模块给出）；切换会话时用作无帧回退的跳转目标。 */
      originSource?: string | null;
      /** 当前编辑器文件（用于配置里的 `${file}` 变量展开）。 */
      currentFile?: string | null;
      /** 调试提交身份（目标 key）；同 key 已有 live 会话或存在同 configName live 会话时排队等待其结束再启动。 */
      submissionKey?: string | null;
    },
  ) => Promise<AcceptedAttempt | null>;
  attachSession: (
    info: DapSessionInfo,
    originSource?: string | null,
    submissionKey?: string | null,
    operation?: { requestId: string; attemptId: string } | null,
  ) => void;
  setPanelError: (projectId: ProjectId | null, message: string | null) => void;
  stopSilent: (projectId?: ProjectId) => Promise<void>;
  setLaunchingFor: (projectId: ProjectId, value: boolean) => void;
  resetSession: (sessionId?: string) => void;
  markSessionTerminatedEarly: (sessionId: string) => void;
  /** 删除一条终态历史会话；live 会话与不存在的 id 为 no-op（不产生孤儿后端会话）。 */
  deleteSession: (sessionId: string) => void;
  debugEntry: (
    projectId: ProjectId,
    entry: EntryPoint,
    currentFile?: string | null,
    workspace?: import('@/shared/utils/workspaceRef').WorkspaceSession,
  ) => Promise<void>;
  runEntry: (projectId: ProjectId, entry: EntryPoint) => void;
  stop: (sessionId?: string) => Promise<void>;
  control: (action: string, sessionId?: string) => Promise<void>;
  clearError: (sessionId?: string) => void;
}

export interface DebugStackSlice {
  beginStop: (sessionId: string) => StopGeneration;
  refreshStackAndVars: (sessionId?: string) => Promise<void>;
  selectFrame: (frameId: number, sessionId?: string) => Promise<void>;
  evaluate: (expression: string, sessionId?: string) => Promise<void>;
}

export interface DebugVariableSlice {
  toggleVariableExpand: (variablesReference: number, sessionId?: string) => Promise<void>;
}

export interface DebugBreakpointSlice {
  breakpoints: Record<string, Record<string, BreakpointEntry[]>>;
  breakpointsMuted: Record<string, boolean>;
  toggleBreakpoint: (projectId: ProjectId, filePath: string, line: number) => Promise<void>;
  removeBreakpoint: (projectId: ProjectId, filePath: string, line: number) => Promise<void>;
  setBreakpointEnabled: (
    projectId: ProjectId,
    filePath: string,
    line: number,
    enabled: boolean,
  ) => Promise<void>;
  setBreakpointsMuted: (projectId: ProjectId, muted: boolean) => Promise<void>;
  loadBreakpoints: (projectId: ProjectId) => Promise<void>;
  getFileBreakpoints: (projectId: ProjectId, filePath: string) => readonly BreakpointEntry[];
  listAllBreakpoints: (projectId: ProjectId) => BreakpointSpec[];
  breakpointCount: (projectId: ProjectId | null) => number;
}

export interface DebugEventsSlice {
  subscribeEvents: () => Promise<UnlistenFn>;
}

export type DebugStore = DebugPanelSlice &
  DebugConsoleSlice &
  DebugConfigSlice &
  DebugSessionSlice &
  DebugStackSlice &
  DebugVariableSlice &
  DebugBreakpointSlice &
  DebugEventsSlice;

export type DebugSliceCreator<T> = StateCreator<DebugStore, [], [], T>;
