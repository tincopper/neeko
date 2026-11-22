import type { UnlistenFn } from '@tauri-apps/api/event';
import type { StateCreator } from 'zustand';

import type { ProjectId } from '@/shared/utils/workspaceRef';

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
 * Debug store 的**能力切片**：每个 slice 只声明自己的 state 与动作。
 *
 * 依赖方向（单向）：`types.ts` 是叶子（纯类型），slice 只依赖它 + `shared.ts`；
 * **slice 之间不互相 import** —— 跨 slice 调用一律经 `get()` 上的组合类型 `DebugStore`。
 */

/** 面板可见性与页签（纯 UI 状态）。 */
export interface DebugPanelSlice {
  panelOpen: boolean;
  panelTab: DebugPanelTab;
  setPanelOpen: (open: boolean) => void;
  openPanel: (tab?: DebugPanelTab) => void;
  /** Toggle debug UI panel open/closed. */
  togglePanel: () => void;
  setPanelTab: (tab: DebugPanelTab) => void;
}

/** 控制台行缓冲（含「相邻 sys 去重 + 每项目 200 行上限」不变式）。 */
export interface DebugConsoleSlice {
  consoleLines: ConsoleLine[];
  /**
   * 写入盖戳上下文（不是渲染依据）：`pushConsole` 用它给新行盖 `projectId`。
   *
   * 换项目只改这个值，**永不清空行** —— 历史是用户对照修代码的证据。
   */
  consoleProjectId: ProjectId | null;
  /** 认领后续 console 行的归属；不碰 `consoleLines`（历史必须保留）。 */
  claimConsole: (projectId: ProjectId) => void;
  pushConsole: (kind: ConsoleLine['kind'], text: string) => void;
}

/** 启动配置与入口点。 */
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

/** Rerun 的 launch 意图：语言侧登记，通用层零语言字面量（D7）。 */
export interface DebugLaunchIntent {
  projectId: ProjectId;
  label: string;
  /** 不透明重放 thunk（自带 reset + 回显，通用层不二次 reset）。 */
  replay: () => Promise<void>;
}

/** 会话生命周期（启动 / 附加 / 停止 / 控制 / 复位 / 面板级错误 / 重跑意图）。 */
export interface DebugSessionSlice {
  session: DapSessionInfo | null;
  error: string | null;
  /** error 所属项目（跨项目切换时按此屏蔽旧项目错误，见 DebugPanel #14）。 */
  errorProjectId: string | null;
  /**
   * 上次成功启动的 launch 意图（Rerun 的素材）。只记 launch 意图，attach
   * （`attachSession`）不登记；Java attach-first 在 `startJavaAttach` 成功后登记
   * （重放 = 重新走 attach 链，与 launch 一致）。
   *
   * **只增不丢（D6）**：仅成功启动后覆盖；失败 / `reset` / `stop` / `terminated`
   * 不清除（终止后重跑是主场景）。
   */
  lastLaunch: DebugLaunchIntent | null;
  /**
   * 启动互斥位：`start` / `startWithConfig` / `rerun` 共用（评审 P3），
   * 防 config 区与工具栏并发启动双链。
   */
  isLaunching: boolean;
  /** 薄 setter：语言侧独立启动链（如 `startJavaDebug` 不经过 `startWithConfig`）自行包互斥位。 */
  setLaunching: (value: boolean) => void;
  setLastLaunch: (intent: DebugLaunchIntent | null) => void;
  /** Rerun：带相同意图再走现有启动链（thunk 自带 reset + 回显，通用层不二次 reset）。 */
  rerun: (projectId: ProjectId) => Promise<void>;
  start: (projectId: ProjectId, currentFile?: string | null) => Promise<void>;
  /**
   * Start a session from a fully-specified synthetic config (editor test debug).
   *
   * `opts.starter`：自定义会话启动（如 Java attach 的单条后端命令）；缺省按 config 起会话。
   * `opts.reset`（默认 true）：调用前是否复位会话状态 —— 调用方若已自行复位（需在复位后
   * 回显命令）传 false，避免再次清空。
   */
  startWithConfig: (
    projectId: ProjectId,
    config: LaunchConfig,
    opts?: { starter?: () => Promise<DapSessionInfo>; reset?: boolean },
  ) => Promise<void>;
  /**
   * 语言侧建立会话后落库（attach / 直连外部端点类会话走这条）：打开面板、互斥、回填栈。
   * 与 `startWithConfig` 的会话收尾语义一致，故语言 store 无需直接改本 store 的 state。
   */
  attachSession: (session: DapSessionInfo) => void;
  /** 面板级错误（置位时打开 Console 并走面板互斥）；`projectId` = 错误所属项目，`null` = 清除。 */
  setPanelError: (projectId: ProjectId | null, message: string | null) => void;
  /** 项目切换时静默释放旧项目会话：终止后端会话、标记 terminated，但不打开面板。 */
  stopSilent: () => Promise<void>;
  /** 新会话开始前的状态复位（语言侧入口自行控制顺序时使用，如先复位再回显命令）。 */
  resetSession: () => void;
  /** Debug a discovered entry (ensures matching launch config). */
  debugEntry: (
    projectId: ProjectId,
    entry: EntryPoint,
    currentFile?: string | null,
  ) => Promise<void>;
  /** Run entry without debugger (terminal task). */
  runEntry: (entry: EntryPoint) => void;
  stop: () => Promise<void>;
  control: (action: string) => Promise<void>;
  clearError: () => void;
}

/** 调用栈、当前帧与求值上下文（停止位置供编辑器画黄线并跟随）。 */
export interface DebugStackSlice {
  frames: StackFrameDto[];
  variables: VariableDto[];
  selectedFrameId: number | null;
  /**
   * 当前停点位置（**规范源身份**，见 `stopLocation.buildStopLocation`）。
   *
   * **唯一位置真相**：黄线与「编辑器跟随停点」都由它派生，不允许有第二个写入口径
   * （旧实现另有写裸 `Source.path` 的路径，会让两处判定分叉）。
   */
  location: StopLocation | null;
  /**
   * 位置变化序号，**严格单调**（停点 / 切帧 / 清空都 +1）。
   *
   * 编辑器侧「跟随停点」以它为事件键：位置值相同也可能是新事件（循环里连续命中同一行），
   * 值相等无法表达「又停了一次」，故不能用位置值当依赖。
   */
  locationSeq: number;
  /**
   * 当前有效停点代际；`null` ⟺ 无有效停点（运行中 / 已结束 / 已复位）。
   *
   * 所有停点异步链在落地前必须校验它（`isSameGeneration(get().generation, gen)`），
   * 否则旧停点的迟到结果会覆盖新停点。
   */
  generation: StopGeneration | null;
  /** 取新代际（使在途旧链全部失效）。`refreshStackAndVars` 入口唯一调用点。 */
  beginStop: (sessionId: string) => StopGeneration;
  refreshStackAndVars: () => Promise<void>;
  selectFrame: (frameId: number) => Promise<void>;
  evaluate: (expression: string) => Promise<void>;
}

/** 变量树的惰性展开（缓存键为 DAP `variablesReference`，随停止上下文失效）。 */
export interface DebugVariableSlice {
  /** Lazy-expanded child variables keyed by `variablesReference`. */
  childrenByRef: Record<number, VariableDto[]>;
  /** Which references are currently expanded in the variables tree. */
  expandedRefs: Record<number, boolean>;
  /** In-flight child fetches keyed by `variablesReference`. */
  loadingRefs: Record<number, boolean>;
  /** Last expansion error keyed by `variablesReference`. */
  varErrors: Record<number, string>;
  /** Expand / collapse a variable node (lazy-fetches children via DAP). */
  toggleVariableExpand: (variablesReference: number) => Promise<void>;
}

/** 断点（projectId → filePath → entries；行号升序、`(line)` 唯一）。 */
export interface DebugBreakpointSlice {
  /** projectId → filePath → entries（`{ line, enabled }`）。 */
  breakpoints: Record<string, Record<string, BreakpointEntry[]>>;
  /** 全局静音（per-project 单 bool；mute 下适配器载荷为空，单个 enabled 位不动）。 */
  breakpointsMuted: Record<string, boolean>;
  /** 存在性 toggle（语义不变：`(file,line)` 有无；disabled 行单击 = 删除）。 */
  toggleBreakpoint: (projectId: ProjectId, filePath: string, line: number) => Promise<void>;
  removeBreakpoint: (projectId: ProjectId, filePath: string, line: number) => Promise<void>;
  /** 改单个使能位（乐观更新 → 下发 enabled 子集 → 回填 verified；失败回滚 + notify）。 */
  setBreakpointEnabled: (
    projectId: ProjectId,
    filePath: string,
    line: number,
    enabled: boolean,
  ) => Promise<void>;
  /** 全局静音开关（乐观更新 → 调后端 → 失败回滚 + notify；entries 不动）。 */
  setBreakpointsMuted: (projectId: ProjectId, muted: boolean) => Promise<void>;
  loadBreakpoints: (projectId: ProjectId) => Promise<void>;
  getFileBreakpoints: (projectId: ProjectId, filePath: string) => readonly BreakpointEntry[];
  listAllBreakpoints: (projectId: ProjectId) => BreakpointSpec[];
  breakpointCount: (projectId: ProjectId | null) => number;
}

/** DAP 事件订阅（无自身 state，只把事件投影到各 slice）。 */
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

/** slice 工厂签名：拿到组合后的 `set`/`get`，只产出自己那一片。 */
export type DebugSliceCreator<T> = StateCreator<DebugStore, [], [], T>;
