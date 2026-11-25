// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockStart = vi.hoisted(() => vi.fn());
const mockStop = vi.hoisted(() => vi.fn());

vi.mock('../taskRunner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../taskRunner')>();
  return {
    ...actual,
    startTaskProcess: (...args: unknown[]) => mockStart(...args),
    stopTaskProcess: (...args: unknown[]) => mockStop(...args),
  };
});

vi.mock('@/features/project/store', () => ({
  useProjectStore: {},
}));

vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: {
    getState: () => ({
      activeProject: {
        id: 'proj-1',
        path: '/tmp/proj',
        name: 'proj',
      },
    }),
  },
}));

vi.mock('@/shared/utils/bottomPanelExclusive', () => ({
  exclusiveOpenTaskConsole: vi.fn(),
  registerTaskConsoleCloser: vi.fn(),
}));

vi.mock('../api/taskApi', () => ({
  getTaskConfigs: vi.fn().mockResolvedValue([]),
  saveTaskConfig: vi.fn(),
  deleteTaskConfig: vi.fn(),
  discoverTaskConfigs: vi.fn().mockResolvedValue([]),
  importDiscoveredTask: vi.fn(),
}));

const mockLspGetServerLogs = vi.hoisted(() => vi.fn());

vi.mock('@/features/lsp/api/lspApi', () => ({
  lspGetServerLogs: (...args: unknown[]) => mockLspGetServerLogs(...args),
}));

import { useProjectStore } from '@/shared/store/projectStore';

import { useTaskStore } from '../store';

describe('task store runTask options (programmatic runs)', () => {
  beforeEach(() => {
    mockStart.mockReset();
    mockStop.mockReset();
    mockStart.mockResolvedValue({ processId: 'pty-1', dispose: vi.fn() });
    mockStop.mockResolvedValue(undefined);
    useTaskStore.setState({
      configs: [],
      discovered: [],
      discovering: false,
      selectedConfigId: null,
      consolePanelOpen: false,
      consoleSessions: [],
      activeConsoleId: null,
    });
  });

  it('should_return_run_id_apply_cwd_override_and_notify_observers', async () => {
    const onOutput = vi.fn();
    const onExit = vi.fn();
    const runId = useTaskStore
      .getState()
      .runTask('cargo test x --no-run', 'cfg-debug', { cwd: '/tmp/wt', onOutput, onExit });

    expect(runId).toBeTypeOf('string');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    const startOpts = mockStart.mock.calls[0][0];
    expect(startOpts.command).toBe('cargo test x --no-run');
    expect(startOpts.cwd).toBe('/tmp/wt');

    startOpts.onOutput('compiled ok\r\n');
    expect(onOutput).toHaveBeenCalledWith('compiled ok\r\n');
    expect(useTaskStore.getState().consoleSessions[0].output).toContain('compiled ok');

    startOpts.onExit(0);
    expect(onExit).toHaveBeenCalledWith(0);
    expect(useTaskStore.getState().consoleSessions[0].status).toBe('idle');
  });

  /**
   * 回归：编辑器 gutter 的 Run 没有对应 task 配置，`resolveTaskName` 找不到配置时
   * 会回退成整行 shell 命令 —— 用户看到 Console tab 标签就是 `cargo test ...`。
   * 语言模块产出的 `name` 必须优先，且重跑（复用同一 tab）时也要刷新。
   */
  it('should_prefer_explicit_name_over_command_and_refresh_it_on_rerun', async () => {
    useTaskStore.getState().runTask("cargo test 'parse_simple'", 'testcase:run:rust:x', {
      name: 'Run test: neeko::parse_simple',
    });
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(useTaskStore.getState().consoleSessions[0].name).toBe('Run test: neeko::parse_simple');

    // 同一 configId 重跑：tab 复用，但名字仍须是语言名（不得退回 command）。
    mockStart.mock.calls[0][0].onExit(0);
    useTaskStore.getState().runTask("cargo test 'parse_simple'", 'testcase:run:rust:x', {
      name: 'Run test: neeko::parse_simple',
    });
    expect(useTaskStore.getState().consoleSessions).toHaveLength(1);
    expect(useTaskStore.getState().consoleSessions[0].name).toBe('Run test: neeko::parse_simple');
  });

  it('should_fall_back_to_command_when_no_name_and_no_config', async () => {
    useTaskStore.getState().runTask('cargo test x', 'unknown-config');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(useTaskStore.getState().consoleSessions[0].name).toBe('cargo test x');
  });

  it('should_return_existing_run_id_when_focusing_running_tab', async () => {
    const first = useTaskStore.getState().runTask('cargo test x', 'cfg-x');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    const second = useTaskStore.getState().runTask('cargo test x', 'cfg-x');
    expect(second).toBe(first);
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  it('should_return_null_when_no_active_project', () => {
    // This suite mocks projectStore with an active project; drop it for this case.
    const original = useProjectStore.getState;
    useProjectStore.getState = (() => ({ ...original(), activeProject: null })) as typeof original;
    try {
      expect(useTaskStore.getState().runTask('x', 'cfg-x')).toBeNull();
    } finally {
      useProjectStore.getState = original;
    }
  });

  it('should_report_exit_and_stop_process_when_closing_running_observed_session', async () => {
    const onOutput = vi.fn();
    const onExit = vi.fn();
    useTaskStore
      .getState()
      .runTask('cargo test x --no-run', 'cfg-debug', { cwd: '/tmp/wt', onOutput, onExit });
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));

    const runId = useTaskStore.getState().consoleSessions[0].id;
    useTaskStore.getState().closeConsoleSession(runId);

    // dispose() detaches the exit listener — close must end the observed run itself.
    expect(onExit).toHaveBeenCalledWith(1);
    expect(mockStop).toHaveBeenCalled();
    expect(useTaskStore.getState().consoleSessions).toHaveLength(0);
    // A late process-exit event after close must not double-fire the observer.
    (mockStart.mock.calls[0][0].onExit as (code: number) => void)(0);
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

describe('task store console / run lifecycle', () => {
  beforeEach(() => {
    mockStart.mockReset();
    mockStop.mockReset();
    mockStart.mockResolvedValue({
      processId: 'pty-1',
      dispose: vi.fn(),
    });
    mockStop.mockResolvedValue(undefined);
    useTaskStore.setState({
      configs: [
        {
          id: 'cfg-build',
          name: 'build',
          command: 'pnpm build',
          scope: 'project',
        },
      ],
      discovered: [],
      discovering: false,
      selectedConfigId: 'cfg-build',
      consolePanelOpen: false,
      consoleSessions: [],
      activeConsoleId: null,
    });
  });

  it('should_start_process_and_open_panel_when_running_task', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');

    await vi.waitFor(() => {
      expect(mockStart).toHaveBeenCalledTimes(1);
    });

    const state = useTaskStore.getState();
    expect(state.consolePanelOpen).toBe(true);
    expect(state.consoleSessions).toHaveLength(1);
    expect(state.consoleSessions[0].status).toBe('running');
    expect(state.consoleSessions[0].command).toBe('pnpm build');
    expect(state.consoleSessions[0].output).toContain('pnpm build');
    expect(state.activeConsoleId).toBe(state.consoleSessions[0].id);

    const startOpts = mockStart.mock.calls[0][0];
    expect(startOpts.command).toBe('pnpm build');
    expect(startOpts.cwd).toBe('/tmp/proj');
  });

  it('should_not_restart_process_when_hiding_and_showing_panel', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));

    const runId = useTaskStore.getState().consoleSessions[0].id;
    // Simulate process output arriving while panel is closed
    const onOutput = mockStart.mock.calls[0][0].onOutput as (c: string) => void;
    useTaskStore.getState().setConsolePanelOpen(false);
    expect(useTaskStore.getState().consolePanelOpen).toBe(false);

    onOutput('hello from build\r\n');
    expect(useTaskStore.getState().consoleSessions[0].output).toContain('hello from build');

    // Re-open panel — must not call start again
    useTaskStore.getState().setConsolePanelOpen(true);
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(useTaskStore.getState().consoleSessions[0].id).toBe(runId);
    expect(useTaskStore.getState().consoleSessions[0].status).toBe('running');
  });

  it('should_focus_existing_running_tab_without_new_process', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));

    useTaskStore.getState().setConsolePanelOpen(false);
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');

    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(useTaskStore.getState().consolePanelOpen).toBe(true);
    expect(useTaskStore.getState().consoleSessions).toHaveLength(1);
  });

  it('should_rerun_finished_task_only_on_explicit_run', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));

    const onExit = mockStart.mock.calls[0][0].onExit as (code: number) => void;
    onExit(0);

    expect(useTaskStore.getState().consoleSessions[0].status).toBe('idle');
    expect(useTaskStore.getState().consoleSessions[0].output).toContain('code 0');

    // Hide/show must not re-run
    useTaskStore.getState().setConsolePanelOpen(false);
    useTaskStore.getState().setConsolePanelOpen(true);
    expect(mockStart).toHaveBeenCalledTimes(1);

    // Explicit run restarts
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(2));
    expect(useTaskStore.getState().consoleSessions).toHaveLength(1);
    expect(useTaskStore.getState().consoleSessions[0].status).toBe('running');
  });

  it('should_mark_stopping_when_user_stops_task', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    const onOutput = mockStart.mock.calls[0][0].onOutput as (c: string) => void;
    onOutput('partial\r\n');

    useTaskStore.getState().stopTask();
    expect(mockStop).toHaveBeenCalled();
    const session = useTaskStore.getState().consoleSessions[0];
    // New behavior: stop marks 'stopping', process exit finalizes to 'idle'.
    expect(session.status).toBe('stopping');
    expect(session.output).toContain('partial');
    expect(session.output).toContain('Stopping');
  });

  it('should_finalize_stopping_to_idle_on_process_exit', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));

    useTaskStore.getState().stopTask();
    expect(useTaskStore.getState().consoleSessions[0].status).toBe('stopping');

    // Simulate process exit after stop.
    const onExit = mockStart.mock.calls[0][0].onExit as (code: number) => void;
    onExit(0);

    const session = useTaskStore.getState().consoleSessions[0];
    expect(session.status).toBe('idle');
    expect(session.output).toContain('Stopped');
  });

  it('should_be_idempotent_when_stopping_already_stopping', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));

    useTaskStore.getState().stopTask();
    const firstSession = useTaskStore.getState().consoleSessions[0];
    expect(firstSession.status).toBe('stopping');

    // Second stop should be a no-op.
    useTaskStore.getState().stopTask();
    const secondSession = useTaskStore.getState().consoleSessions[0];
    expect(secondSession.status).toBe('stopping');
    // Should not append a second [Stopping…] banner.
    expect(secondSession.output.match(/Stopping/g)?.length).toBe(1);
  });

  it('should_open_lsp_log_console_tab_and_not_stop_process_on_close', async () => {
    mockLspGetServerLogs.mockReset();
    mockLspGetServerLogs.mockResolvedValue([
      { timestamp: '1', level: 'warn', message: 'stderr line' },
    ]);

    await useTaskStore.getState().openLspLogConsole({
      projectId: 'proj-1',
      projectPath: '/tmp/proj',
      languageId: 'rust',
      serverName: 'rust-analyzer',
    });

    const state = useTaskStore.getState();
    expect(state.consolePanelOpen).toBe(true);
    expect(state.consoleSessions).toHaveLength(1);
    expect(state.consoleSessions[0].source).toBe('lsp');
    expect(state.consoleSessions[0].name).toBe('rust-analyzer');
    expect(state.consoleSessions[0].output).toContain('stderr line');
    expect(state.activeConsoleId).toBe(state.consoleSessions[0].id);
    expect(mockLspGetServerLogs).toHaveBeenCalledWith('/tmp/proj', 'rust', 500);

    // Focus existing tab instead of duplicating
    await useTaskStore.getState().openLspLogConsole({
      projectId: 'proj-1',
      projectPath: '/tmp/proj',
      languageId: 'rust',
      serverName: 'rust-analyzer',
    });
    expect(useTaskStore.getState().consoleSessions).toHaveLength(1);

    // Closing LSP tab must not call stopTaskProcess
    const id = useTaskStore.getState().consoleSessions[0].id;
    useTaskStore.getState().closeConsoleSession(id);
    expect(mockStop).not.toHaveBeenCalled();
    expect(useTaskStore.getState().consoleSessions).toHaveLength(0);
  });
});
