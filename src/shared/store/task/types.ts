import type { StateCreator } from 'zustand';

import type { DiscoveredTask, TaskConfig, TaskRun } from '@/shared/types/task';
import type { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

/** Optional cwd override + output/exit observers for programmatic runs (editor test Run/Debug). */
export interface RunTaskOptions {
  /**
   * 会话显示名（如 `Run test: pkg.TestAdd`）。
   *
   * 程序化运行（编辑器 gutter 的 Run）**没有**对应的 task 配置，`resolveTaskName` 找不到
   * 配置就只能回退成整行 shell 命令 —— 那正是「Run 标签显示命令行」的成因。
   * 名字由语言模块产出（`languages/<lang>/names.ts`，与 Debug 同一套），本层只消费。
   */
  name?: string;
  /** Workspace captured when this launch was requested; otherwise use the active workspace. */
  workspace?: WorkspaceSession;
  /** cwd 覆盖（语言 runner 的模块子目录，须落在运行根之内）；缺省 = Workspace 的运行根。 */
  cwd?: string;
  onOutput?: (chunk: string) => void;
  onExit?: (exitCode: number) => void;
}

export interface TaskStoreState {
  configs: TaskConfig[];
  discovered: DiscoveredTask[];
  discovering: boolean;
  selectedConfigId: string | null;

  /** Task runs (output sessions) shown as Console tabs. */
  consoleSessions: TaskRun[];
  activeConsoleId: string | null;

  loadConfigs: (projectPath?: string) => Promise<void>;
  /** `projectPath` = **发现根**（worktree 视图下 = workspace root；主仓回落项目根）。 */
  loadDiscovered: (projectPath?: string | null) => Promise<void>;
  /**
   * `projectPath` = 配置**存储**根（`<project>/.neeko/tasks.json`，跨 worktree 共享）；
   * `discoveryRoot` = 发现根（默认回落 `projectPath`）——worktree 视图下二者不同。
   */
  importDiscovered: (
    task: DiscoveredTask,
    projectPath: string,
    projectId?: ProjectId,
    discoveryRoot?: string | null,
  ) => Promise<void>;
  importAllDiscovered: (
    projectPath: string,
    projectId?: ProjectId,
    discoveryRoot?: string | null,
  ) => Promise<void>;
  addConfig: (config: TaskConfig, projectPath?: string) => Promise<void>;
  updateConfig: (config: TaskConfig, projectPath?: string) => Promise<void>;
  deleteConfig: (
    id: string,
    scope: string,
    projectPath?: string,
    discoveryRoot?: string | null,
  ) => Promise<void>;

  /** Start (or re-run) a task; process + buffer live independent of panel mount. */
  runTask: (command: string, configId: string, options?: RunTaskOptions) => string | null;
  stopTask: (runId?: string) => void;

  setSelectedConfig: (id: string | null) => void;
  setActiveConsoleId: (id: string | null) => void;
  /** Close a Console tab; stops process if still running and drops the buffer. */
  closeConsoleSession: (id: string) => void;
  /**
   * Open/focus a Console tab for LSP server logs (does not stop the LSP process).
   * Fetches initial logs; caller/panel may poll while the tab stays active.
   */
  openLspLogConsole: (args: {
    projectId: ProjectId;
    projectPath: string;
    languageId: string;
    serverName: string;
  }) => Promise<void>;
  /** Refresh output for an LSP log tab (used by Console poll). */
  refreshLspLogConsole: (sessionId: string) => Promise<void>;
  /**
   * Open/focus the per-repo Git Console tab and return its run id.
   *
   * One stable tab per repo — every git op appends there (`header` is written as
   * the `$ …` command line). Backend output arrives via `git-operation-output`
   * events routed by `useGitConsoleBridge`.
   */
  openGitConsole: (args: { projectId: ProjectId; projectPath: string; header: string }) => string;
  /** Append a streamed chunk to a git Console run (no-op when the tab was closed). */
  appendGitConsoleOutput: (runId: string, chunk: string) => void;
  /** Mark a git Console run finished (`ok=false` → failed, buffer kept). */
  finishGitConsole: (runId: string, ok: boolean) => void;
  /**
   * 失败收尾：错误行落进 Console 再标 failed（缓冲区保留，便于回看现场）。
   * 返回 true 表示这次是**用户取消**（已按 `[Stopped]` 收尾，调用方不应再弹错误 toast）。
   */
  failGitConsole: (runId: string, error: unknown) => boolean;
  /** AuthRequired 收尾：标注等待认证并按非失败结束本次运行（凭据对话接管）。 */
  awaitAuthGitConsole: (runId: string) => void;
  /**
   * 请求取消进行中的 git 同步操作；`runId` 透传给后端做目标限定（单飞槽里 run id 匹配才取消），
   * 避免陈旧的仓库 tab 误取消另一个仓库的操作。
   * 状态先置 `stopping`；后端进程树被杀后由命令的 reject 路径按 [Stopped] 收尾。
   */
  cancelGitConsole: (runId: string) => Promise<void>;
}

export type TaskSliceCreator<T> = StateCreator<TaskStoreState, [], [], T>;

/** slice 的 `set`（zustand store 的 `setState`；需要读状态的 slice 追加 `get` 形参）。 */
export type TaskStoreSet = Parameters<TaskSliceCreator<unknown>>[0];
