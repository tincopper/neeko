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

import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useTaskStore } from '../store';

const PROJ = 'proj-1' as ProjectId;

/** 当前项目的底部槽位占用者（生产同一 selector，避免测试另写判据）。 */
const owner = () => selectBottomPanelOwner(useBottomPanelStore.getState(), PROJ);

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
      consoleSessions: [],
      activeConsoleId: null,
    });
    useBottomPanelStore.setState({ ownerByProject: {} });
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
      consoleSessions: [],
      activeConsoleId: null,
    });
    useBottomPanelStore.setState({ ownerByProject: {} });
  });

  it('should_start_process_and_open_panel_when_running_task', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');

    await vi.waitFor(() => {
      expect(mockStart).toHaveBeenCalledTimes(1);
    });

    const state = useTaskStore.getState();
    expect(owner()).toBe('task-console');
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
    useBottomPanelStore.getState().closePanel(PROJ, 'task-console');
    expect(owner()).toBeNull();

    onOutput('hello from build\r\n');
    expect(useTaskStore.getState().consoleSessions[0].output).toContain('hello from build');

    // Re-open panel — must not call start again
    useBottomPanelStore.getState().openPanel(PROJ, 'task-console');
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(useTaskStore.getState().consoleSessions[0].id).toBe(runId);
    expect(useTaskStore.getState().consoleSessions[0].status).toBe('running');
  });

  it('should_focus_existing_running_tab_without_new_process', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));

    useBottomPanelStore.getState().closePanel(PROJ, 'task-console');
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');

    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(owner()).toBe('task-console');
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
    useBottomPanelStore.getState().closePanel(PROJ, 'task-console');
    useBottomPanelStore.getState().openPanel(PROJ, 'task-console');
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

  it('should_fold_server_internal_logs_below_visible_ones_with_count', async () => {
    // AC3 的**真实消费点**：折叠必须发生在 store → output 的渲染链上，
    // 而不只是纯函数单测里。事故样本：jdtls 把 Eclipse/m2e 内部异常当 error 发出。
    mockLspGetServerLogs.mockReset();
    mockLspGetServerLogs.mockResolvedValue([
      {
        timestamp: '1',
        level: 'error',
        message: 'LSP initialization: no response received',
        source: 'lifecycle',
      },
      {
        timestamp: '2',
        level: 'error',
        message:
          "Cannot nest 'hodor-register-embedded/target/generated-sources/annotations' inside 'target/generated-sources'",
        source: 'server-internal',
      },
      { timestamp: '3', level: 'error', message: 'still running fine', source: 'protocol' },
    ]);

    await useTaskStore.getState().openLspLogConsole({
      projectId: 'proj-1',
      projectPath: '/tmp/proj',
      languageId: 'java',
      serverName: 'jdtls',
    });

    const output = useTaskStore.getState().consoleSessions[0].output;
    const lifecycleAt = output.indexOf('no response received');
    const protocolAt = output.indexOf('still running fine');
    const foldHeaderAt = output.indexOf('另有 1 条服务器内部日志');
    const internalAt = output.indexOf('Cannot nest');

    expect(lifecycleAt).toBeGreaterThanOrEqual(0);
    expect(protocolAt).toBeGreaterThanOrEqual(0);
    expect(foldHeaderAt).toBeGreaterThan(protocolAt);
    // 折叠段标题在前，条目紧随其后
    expect(internalAt).toBeGreaterThan(foldHeaderAt);
    // 不丢证据：内部条目仍在输出里（折叠 ≠ 隐藏）
    expect(internalAt).toBeGreaterThanOrEqual(0);
  });

  it('should_append_explanation_after_known_noise_line_without_replacing_it', async () => {
    // AC2/AC3：解释层必须发生在 store → output 的真实渲染链上，且**原文不丢**。
    const raw =
      'Java Model Exception: Error in Java Model (code 964): Cannot nest ' +
      "'hodor-register-embedded/target/generated-sources/annotations' inside " +
      "'hodor-register-embedded/target/generated-sources'";
    mockLspGetServerLogs.mockReset();
    mockLspGetServerLogs.mockResolvedValue([
      { timestamp: '1', level: 'error', message: raw, source: 'server-internal' },
    ]);

    await useTaskStore.getState().openLspLogConsole({
      projectId: 'proj-1',
      projectPath: '/tmp/proj',
      languageId: 'java',
      serverName: 'jdtls',
    });

    const output = useTaskStore.getState().consoleSessions[0].output;
    // 原文逐字保留（解释是追加，不是替换）
    expect(output).toContain(raw);
    // 解释紧随其后，且带缩进标记（视觉上属于上一行）
    const rawAt = output.indexOf(raw);
    const noteAt = output.indexOf('↳ 原因：');
    expect(noteAt).toBeGreaterThan(rawAt);
    expect(output).toContain('不影响编辑与调试');
  });

  it('should_leave_unknown_lines_byte_identical', async () => {
    // AC3：未命中任何模式的行行为与改动前完全一致（不得因「不认识」而降级/加注）
    mockLspGetServerLogs.mockReset();
    mockLspGetServerLogs.mockResolvedValue([
      { timestamp: '1', level: 'error', message: 'plain unknown line', source: 'protocol' },
    ]);

    await useTaskStore.getState().openLspLogConsole({
      projectId: 'proj-1',
      projectPath: '/tmp/proj',
      languageId: 'rust',
      serverName: 'rust-analyzer',
    });

    const output = useTaskStore.getState().consoleSessions[0].output;
    expect(output).toContain('plain unknown line');
    expect(output).not.toContain('↳');
    expect(output).not.toContain('原因：');
  });

  it('should_not_render_fold_header_when_all_entries_are_visible', async () => {
    mockLspGetServerLogs.mockReset();
    mockLspGetServerLogs.mockResolvedValue([
      { timestamp: '1', level: 'info', message: 'aaa first', source: 'protocol' },
      { timestamp: '2', level: 'warn', message: 'bbb second', source: 'lifecycle' },
    ]);

    await useTaskStore.getState().openLspLogConsole({
      projectId: 'proj-1',
      projectPath: '/tmp/proj',
      languageId: 'rust',
      serverName: 'rust-analyzer',
    });

    const output = useTaskStore.getState().consoleSessions[0].output;
    expect(output).not.toContain('服务器内部日志');
    expect(output.indexOf('aaa first')).toBeLessThan(output.indexOf('bbb second'));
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
    expect(owner()).toBe('task-console');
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
  it('should_close_slot_only_when_that_project_has_no_console_session_left', async () => {
    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(owner()).toBe('task-console');

    // 仍有会话 ⇒ 关一个 tab 不收起面板
    const first = useTaskStore.getState().consoleSessions[0].id;
    useTaskStore.getState().runTask('pnpm test', 'cfg-test');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(2));
    useTaskStore.getState().closeConsoleSession(first);
    expect(owner()).toBe('task-console');

    // 该项目最后一个会话关掉 ⇒ 槽位清空
    const last = useTaskStore.getState().consoleSessions[0].id;
    useTaskStore.getState().closeConsoleSession(last);
    expect(useTaskStore.getState().consoleSessions).toHaveLength(0);
    expect(owner()).toBeNull();
  });

  it('should_not_touch_other_projects_slot_when_closing_its_sessions', async () => {
    // 另一个项目占着底部槽位（problems），本项目跑任务不应把它当成自己的
    const OTHER = 'proj-2' as ProjectId;
    useBottomPanelStore.getState().openPanel(OTHER, 'problems');

    useTaskStore.getState().runTask('pnpm build', 'cfg-build');
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));

    expect(owner()).toBe('task-console');
    expect(selectBottomPanelOwner(useBottomPanelStore.getState(), OTHER)).toBe('problems');

    const id = useTaskStore.getState().consoleSessions[0].id;
    useTaskStore.getState().closeConsoleSession(id);
    // 本项目槽位清空，另一个项目的占用不受影响
    expect(owner()).toBeNull();
    expect(selectBottomPanelOwner(useBottomPanelStore.getState(), OTHER)).toBe('problems');
  });
});
