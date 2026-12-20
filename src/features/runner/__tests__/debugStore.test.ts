// @vitest-environment node
import { listen } from '@tauri-apps/api/event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DAP_EVENT } from '@/shared/events';
import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useNotificationStore } from '@/shared/store/notificationStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import { deferred, flushMicrotasks } from '@/testing/async';
import { resetBottomPanels } from '@/testing/uiState';

import type * as DebugApi from '../api/debugApi';
import { useDebugStore } from '../store/debugStore';
import { useJavaDebugStore } from '../store/javaDebugStore';
import type { DapEventPayload, StackFrameDto, VariableDto } from '../types';

const dapVariablesByReference = vi.hoisted(() => vi.fn());
const dapVariables = vi.hoisted(() => vi.fn());
const dapStackTrace = vi.hoisted(() => vi.fn());
const dapControl = vi.hoisted(() => vi.fn());
const dapStopSession = vi.hoisted(() => vi.fn());
const dapEvaluate = vi.hoisted(() => vi.fn());
const debugJavaStart = vi.hoisted(() => vi.fn());
const ensureStopSourceTab = vi.hoisted(() => vi.fn());

vi.mock('../api/debugApi', async (importOriginal) => ({
  ...(await importOriginal<typeof DebugApi>()),
  dapVariables,
  dapVariablesByReference,
  dapStackTrace,
  dapControl,
  dapStopSession,
  dapEvaluate,
  debugJavaStart,
}));

// 隔离 store 编排与 tab 生命周期（tab 生命周期由 navigate.test.ts 覆盖）。
vi.mock('../navigate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../navigate')>()),
  ensureStopSourceTab,
}));

type DapListener = (event: { payload: DapEventPayload }) => void;

async function subscribeAndGrabDapListener(): Promise<DapListener> {
  await useDebugStore.getState().subscribeEvents();
  const calls = vi.mocked(listen).mock.calls;
  const dapEventCall = calls.find(([name]) => name === DAP_EVENT);
  if (!dapEventCall) throw new Error('dap-event listener not registered');
  return dapEventCall[1] as DapListener;
}

function makeVar(name: string, ref = 0, value = 'v'): VariableDto {
  return { name, value, type: null, variablesReference: ref };
}

function sessionInfo(sessionId = 's1', status = 'stopped') {
  return {
    sessionId,
    projectId: 'p1',
    projectPath: '/proj',
    configName: 'cfg',
    status,
  } as const;
}

function seedLiveSession(status = 'stopped', sessionId = 's1') {
  useDebugStore.getState().registerSession(sessionInfo(sessionId, status));
  useDebugStore.setState({
    sessionsById: {
      ...useDebugStore.getState().sessionsById,
      [sessionId]: {
        ...useDebugStore.getState().sessionsById[sessionId],
        variables: [makeVar('m', 100, '{...}')],
      },
    },
  });
}

/** 底部槽位占用者（生产同一 selector）。 */
const slotOwner = (projectId: string) =>
  selectBottomPanelOwner(useBottomPanelStore.getState(), projectId as never);

function record(sessionId = 's1') {
  const value = useDebugStore.getState().sessionsById[sessionId];
  if (!value) throw new Error(`missing debug session ${sessionId}`);
  return value;
}

function patchRecord(sessionId: string, patch: Partial<ReturnType<typeof record>>) {
  const current = record(sessionId);
  useDebugStore.setState({
    sessionsById: {
      ...useDebugStore.getState().sessionsById,
      [sessionId]: { ...current, ...patch },
    },
  });
}

/** Seed + expand one variable, returning the store snapshot after expansion. */
async function seedExpanded(sessionId = 's1') {
  seedLiveSession('stopped', sessionId);
  dapVariablesByReference.mockResolvedValue([makeVar('fetched_at', 0, '2026-09-04')]);
  await useDebugStore.getState().toggleVariableExpand(100, sessionId);
}

function expansionState(sessionId = 's1') {
  const s = record(sessionId);
  return {
    childrenByRef: s.childrenByRef,
    expandedRefs: s.expandedRefs,
    loadingRefs: s.loadingRefs,
    varErrors: s.varErrors,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ byProject: {} });
  resetBottomPanels();
  dapVariables.mockResolvedValue([]);
  useDebugStore.setState({
    sessionsById: {},
    selectedSessionIdByProject: {},
    launchingProjects: {},
    buildProgressByProject: {},
    pendingOperationsByRequest: {},
    attemptsById: {},
    latestAttemptByRequest: {},
    pendingAttemptByRequest: {},
    projectDiagnostics: {},
    pendingLaunchLinesByProject: {},
    error: null,
    errorProjectId: null,
  });
});

describe('debugStore.toggleVariableExpand', () => {
  it('should_fetch_and_cache_children_on_first_expand', async () => {
    await seedExpanded();

    expect(dapVariablesByReference).toHaveBeenCalledWith('s1', 100);
    expect(record().childrenByRef[100]).toEqual([makeVar('fetched_at', 0, '2026-09-04')]);
    expect(record().expandedRefs[100]).toBe(true);
  });

  it('should_not_refetch_when_collapsing_then_reexpanding', async () => {
    await seedExpanded();

    await useDebugStore.getState().toggleVariableExpand(100, 's1'); // collapse
    expect(record().expandedRefs[100]).toBe(false);

    await useDebugStore.getState().toggleVariableExpand(100, 's1'); // re-expand
    expect(dapVariablesByReference).toHaveBeenCalledTimes(1);
    expect(record().expandedRefs[100]).toBe(true);
  });

  it('should_set_and_clear_loading_state', async () => {
    seedLiveSession();
    let resolveFetch: (v: VariableDto[]) => void = () => {};
    dapVariablesByReference.mockReturnValue(
      new Promise<VariableDto[]>((r) => {
        resolveFetch = r;
      }),
    );

    const pending = useDebugStore.getState().toggleVariableExpand(100, 's1');
    expect(record().loadingRefs[100]).toBe(true);
    resolveFetch([makeVar('a')]);
    await pending;
    expect(record().loadingRefs[100]).toBe(false);
  });

  it('should_record_error_and_allow_retry_on_failure', async () => {
    seedLiveSession();
    dapVariablesByReference.mockRejectedValueOnce(new Error('stale ref'));
    dapVariablesByReference.mockResolvedValueOnce([makeVar('a')]);

    await useDebugStore.getState().toggleVariableExpand(100, 's1');
    expect(record().varErrors[100]).toBe('stale ref');
    expect(record().expandedRefs[100]).toBe(false);

    await useDebugStore.getState().toggleVariableExpand(100, 's1');
    expect(record().varErrors[100]).toBeUndefined();
    expect(record().expandedRefs[100]).toBe(true);
  });

  it('should_be_noop_without_live_session', async () => {
    seedLiveSession();
    useDebugStore.setState({ sessionsById: {} });
    await useDebugStore.getState().toggleVariableExpand(100, 's1');
    expect(dapVariablesByReference).not.toHaveBeenCalled();
  });

  it('should_be_noop_for_leaf_variable', async () => {
    seedLiveSession();
    await useDebugStore.getState().toggleVariableExpand(0, 's1');
    expect(dapVariablesByReference).not.toHaveBeenCalled();
  });
});

describe('debugStore variable expansion cache invalidation', () => {
  it('should_clear_expansion_cache_on_continued_event', async () => {
    await seedExpanded();
    seedLiveSession('running'); // continued → status running

    const handler = await subscribeAndGrabDapListener();
    handler({ payload: { sessionId: 's1', projectId: 'p1', kind: 'continued', body: {} } });

    expect(expansionState()).toEqual({
      childrenByRef: {},
      expandedRefs: {},
      loadingRefs: {},
      varErrors: {},
    });
  });

  it('should_clear_expansion_cache_on_terminated_event', async () => {
    await seedExpanded();

    const handler = await subscribeAndGrabDapListener();
    handler({ payload: { sessionId: 's1', projectId: 'p1', kind: 'terminated', body: {} } });

    expect(record().info.status).toBe('terminated');
    expect(expansionState()).toEqual({
      childrenByRef: {},
      expandedRefs: {},
      loadingRefs: {},
      varErrors: {},
    });
  });

  it('should_clear_expansion_cache_when_switching_frames', async () => {
    await seedExpanded();
    dapVariablesByReference.mockClear();
    dapVariables.mockResolvedValue([makeVar('other', 0)]);
    useDebugStore.setState({
      sessionsById: {
        ...useDebugStore.getState().sessionsById,
        s1: {
          ...record(),
          info: sessionInfo('s1', 'stopped'),
          frames: [{ id: 5, name: 'main', sourcePath: '/proj/main.go', line: 3, column: 1 }],
        },
      },
    });

    await useDebugStore.getState().selectFrame(5, 's1');

    expect(record().childrenByRef).toEqual({});
    expect(record().expandedRefs).toEqual({});
  });
});

describe('debugStore.pushConsoleFor — 会话建立前的输出', () => {
  it('should_keep_repeated_program_output_verbatim', () => {
    // 实证：同一用例两次 println("0:2")，第二行被旧去重吞掉 —— 程序输出必须逐字保留。
    useDebugStore.getState().beginLaunch('p1');
    const push = useDebugStore.getState().pushConsoleFor;
    push('p1', 'out', '0:2');
    push('p1', 'out', '0:2');
    const texts = (useDebugStore.getState().projectDiagnostics.p1 ?? []).map((l) => l.text);
    expect(texts).toEqual(['0:2', '0:2']);
  });

  it('should_still_dedup_consecutive_identical_sys_lines', () => {
    useDebugStore.getState().beginLaunch('p1');
    const push = useDebugStore.getState().pushConsoleFor;
    push('p1', 'sys', 'Starting: Debug test: test1…');
    push('p1', 'sys', 'Starting: Debug test: test1…');
    const texts = (useDebugStore.getState().projectDiagnostics.p1 ?? []).map((l) => l.text);
    expect(texts).toEqual(['Starting: Debug test: test1…']);
  });

  /**
   * 回归（红线 17）：两个项目并发启动，后者不得改变前者的归属。
   *
   * 旧实现 `pushConsole(kind, text)` 从全局 `pendingConsoleProjectId` 反查项目，
   * 第二个项目的 `claimConsole` 会让第一个项目后续的行写进第二个项目的 bucket。
   */
  it('should_not_cross_attributes_between_concurrent_projects', () => {
    const push = useDebugStore.getState().pushConsoleFor;
    useDebugStore.getState().beginLaunch('p1');
    push('p1', 'sys', 'p1: building…');
    useDebugStore.getState().beginLaunch('p2');
    push('p2', 'sys', 'p2: building…');
    push('p1', 'err', 'p1: build failed');

    const texts = (pid: string) =>
      (useDebugStore.getState().projectDiagnostics[pid] ?? []).map((l) => l.text);
    expect(texts('p1')).toEqual(['p1: building…', 'p1: build failed']);
    expect(texts('p2')).toEqual(['p2: building…']);
  });
});

// Java 会话入口已迁到 `store/javaDebugStore.ts`（方案 B 阶段 4）；本用例依赖本文件既有的
// DAP api mock 设置，故留在此处，仅把调用目标改为语言 store。
describe('javaDebugStore.startJavaDebug', () => {
  const failedAttempt = {
    attemptId: 'a1',
    requestId: 'unused',
    projectId: 'p1',
    seq: 1,
    revision: 1,
    cause: 'initial' as const,
    state: 'failed' as const,
    artifact: null,
    sessionId: null,
    error: { code: 'java_backend_unavailable', message: 'no bundle' },
  };

  it('无激活 worktree → request.worktreePath 为 null（主仓单元）', async () => {
    const target = { probeClass: 'A', cwd: '/proj', testName: 't', mainClass: 'A', args: [] };
    debugJavaStart.mockImplementation(async (request) => ({
      outcome: { kind: 'unavailable', message: 'no bundle', staticallyDetectable: false },
      attempt: { ...failedAttempt, requestId: request.requestId },
    }));

    await useJavaDebugStore.getState().startJavaDebug('p1', target);

    expect(debugJavaStart).toHaveBeenCalledTimes(1);
    const request = debugJavaStart.mock.calls[0][0];
    expect(request.worktreePath).toBeNull();
    expect(request.target).toEqual({
      kind: 'java',
      probeClass: 'A',
      cwd: '/proj',
      testName: 't',
      mainClass: 'A',
      args: [],
      launcherJar: null,
      projectName: null,
    });
    expect(request).not.toHaveProperty('program');
  });

  it('激活 worktree → request.worktreePath 携带该单元根', async () => {
    const wt = '/home/u/.neeko/worktrees/fix-1';
    useWorkspaceStore.getState().setActiveWorkspace('p1', wt);
    const target = { probeClass: 'A', cwd: `${wt}/mod`, testName: 't', mainClass: 'A', args: [] };
    debugJavaStart.mockImplementation(async (request) => ({
      outcome: { kind: 'unavailable', message: 'no bundle', staticallyDetectable: false },
      attempt: { ...failedAttempt, requestId: request.requestId },
    }));

    await useJavaDebugStore.getState().startJavaDebug('p1', target);

    expect(debugJavaStart).toHaveBeenCalledTimes(1);
    expect(debugJavaStart.mock.calls[0][0].worktreePath).toBe(wt);
  });

  it('session 结果把 requestId / attemptId 绑定到会话记录', async () => {
    const target = { probeClass: 'A', cwd: '/proj', testName: 't', mainClass: 'A', args: [] };
    const session = {
      sessionId: 'js1',
      projectId: 'p1',
      projectPath: '/proj',
      configName: 't',
      status: 'running',
    } as const;
    debugJavaStart.mockImplementation(async (request) => ({
      outcome: { kind: 'session', session },
      attempt: {
        ...failedAttempt,
        requestId: request.requestId,
        state: 'running',
        sessionId: 'js1',
        error: null,
      },
    }));

    await useJavaDebugStore.getState().startJavaDebug('p1', target);

    const request = debugJavaStart.mock.calls[0][0];
    const record = useDebugStore.getState().sessionsById['js1'];
    expect(record.requestId).toBe(request.requestId);
    expect(record.attemptId).toBe('a1');
    expect(useDebugStore.getState().attemptsById.a1.state).toBe('running');
  });
});

describe('debugStore.refreshStackAndVars stops', () => {
  const REGISTRY_FRAME = {
    id: 7,
    name: 'serde::de::value::borrowed_str_deserialize',
    sourcePath:
      '/home/u/.cargo/registry/src/index.crates.io-6facae9b0d0d8f07/serde-1.0.219/src/de.rs',
    line: 1234,
    column: 5,
  };
  const GO_RUNTIME_FRAME = {
    id: 3,
    name: 'runtime.main',
    sourcePath: '/usr/local/go/src/runtime/proc.go',
    line: 250,
    column: 1,
  };

  function seedStoppedSession() {
    seedLiveSession('stopped');
  }

  it('should_park_third_party_stop_and_highlight_it', async () => {
    seedStoppedSession();
    dapStackTrace.mockResolvedValue([REGISTRY_FRAME]);

    await useDebugStore.getState().refreshStackAndVars('s1');

    expect(dapControl).not.toHaveBeenCalledWith('s1', 'continue');
    expect(record().selectedFrameId).toBe(7);
    expect(record().location).toEqual({
      identity: REGISTRY_FRAME.sourcePath,
      line: 1234,
      column: 5,
    });
  });

  /// 回归：停在 JDK 方法、调用方是项目文件时，编辑器必须跟**栈顶 JDK 帧**。
  /// 「优先项目帧」会把编辑器拉回调用方文件 → 用户看到「跳不到 System.out.println」。
  it('should_open_the_library_stop_frame_not_the_caller_project_frame', async () => {
    seedStoppedSession();
    const jdkFrame = {
      id: 1,
      name: 'PrintStream.println(String)',
      sourcePath:
        '/Users/u/.neeko/java-src-cache/jdk-src-21.0.12.1/java.base/java/io/PrintStream.java',
      line: 1167,
      column: 1,
    };
    const callerFrame = {
      id: 2,
      name: 'ArrayTest.test1()',
      sourcePath: '/proj/src/test/java/ArrayTest.java',
      line: 7,
      column: 1,
    };
    dapStackTrace.mockResolvedValue([jdkFrame, callerFrame]);

    await useDebugStore.getState().refreshStackAndVars('s1');

    expect(record().selectedFrameId).toBe(1);
    // location.identity 用**规范身份**（jdt 形态）：与 tab 身份、断点 key 同一套，
    // 黄线判定退化为精确相等。
    expect(record().location?.identity).toBe('jdt:/java.base/java/io/PrintStream.java');
    // 把**整只帧**交给 navigate：身份归一与内容通道选择都在那一层做
    expect(ensureStopSourceTab).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p1',
        projectPath: '/proj',
        frame: jdkFrame,
        sessionId: 's1',
        isCurrent: expect.any(Function),
      }),
      expect.any(Function),
    );
  });

  it('should_never_auto_continue_stdlib_stop', async () => {
    seedStoppedSession();
    dapStackTrace.mockResolvedValue([GO_RUNTIME_FRAME]);

    await useDebugStore.getState().refreshStackAndVars('s1');

    expect(dapControl).not.toHaveBeenCalled();
    expect(record().location?.identity).toBe(GO_RUNTIME_FRAME.sourcePath);
  });

  it('should_select_top_frame_without_highlight_when_no_frame_has_source', async () => {
    seedStoppedSession();
    dapStackTrace.mockResolvedValue([
      { id: 9, name: 'native', sourcePath: null, line: 0, column: 0 },
    ]);

    await useDebugStore.getState().refreshStackAndVars('s1');

    expect(record().selectedFrameId).toBe(9);
    expect(record().location).toBeNull();
  });

  it('should_open_adapter_virtual_source_when_no_frame_has_a_path', async () => {
    seedStoppedSession();
    dapStackTrace.mockResolvedValue([
      {
        id: 11,
        name: 'remote.frame',
        sourcePath: null,
        line: 3,
        column: 0,
        sourceReference: 42,
        sourceName: 'Foo.java',
      },
    ]);

    await useDebugStore.getState().refreshStackAndVars('s1');

    expect(record().selectedFrameId).toBe(11);
    expect(record().location).toEqual({
      identity: 'dap-source:/42/Foo.java',
      line: 3,
      column: 0,
    });
    expect(ensureStopSourceTab).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p1',
        projectPath: '/proj',
        frame: expect.objectContaining({ sourceReference: 42, sourceName: 'Foo.java' }),
        sessionId: 's1',
      }),
      expect.any(Function),
    );
  });

  it('should_open_path_source_when_a_frame_has_one', async () => {
    seedStoppedSession();
    dapStackTrace.mockResolvedValue([GO_RUNTIME_FRAME]);

    await useDebugStore.getState().refreshStackAndVars('s1');

    expect(ensureStopSourceTab).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p1',
        projectPath: '/proj',
        frame: GO_RUNTIME_FRAME,
        sessionId: 's1',
      }),
      expect.any(Function),
    );
  });
});

/**
 * Neeko Check F14：`logDebugStackError` 曾有一段「两个分支体完全相同」的死条件 ——
 * 它想表达的策略是「栈 race 只记日志、不弹 toast」。这里把**策略**（而非那段死代码）钉住，
 * 防止后人顺手加回一个 toast。
 */
describe('debugStore 栈刷新失败的处理策略', () => {
  it('should_log_without_toast_when_stack_fetch_keeps_failing', async () => {
    seedLiveSession('stopped');
    useNotificationStore.setState({ notifications: [], unreadCount: 0 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Delve 的 stack race 是瞬态：重试一次后仍失败
    dapStackTrace.mockRejectedValue(new Error('Delve: Dummy thread'));

    vi.useFakeTimers();
    try {
      const pending = useDebugStore.getState().refreshStackAndVars('s1');
      await vi.advanceTimersByTimeAsync(150); // 触发内置的一次重试
      await pending;

      expect(warn).toHaveBeenCalledWith('[debug]', 'Error: Delve: Dummy thread');
      // 不弹 toast：错误已进 Debug Console，toast 只会是零信息量的打扰
      expect(useNotificationStore.getState().notifications).toEqual([]);
      expect(record().consoleLines.map((l) => l.kind)).toContain('err');
    } finally {
      vi.useRealTimers();
      // spy 必须在 finally 里摘：若断言失败就跳过 mockRestore，泄漏的 console.warn spy
      // 会静音后续用例的输出 —— 恰好掩盖后续失败（Neeko Check F21）。
      warn.mockRestore();
    }
  });
});

describe('debugStore.selectSession — 切换 session 同步源码 tab', () => {
  it('切到另一条有停点的 session → 请求激活该 session 的停点源码 tab', async () => {
    useDebugStore.getState().registerSession(sessionInfo('s1', 'stopped'));
    useDebugStore.getState().registerSession(sessionInfo('s2', 'stopped'));
    const s2 = useDebugStore.getState().sessionsById.s2;
    useDebugStore.setState({
      sessionsById: {
        ...useDebugStore.getState().sessionsById,
        s2: {
          ...s2,
          frames: [{ id: 7, name: 'b', sourcePath: '/proj/b.go', line: 2, column: 1 }],
          selectedFrameId: 7,
          location: { identity: '/proj/b.go', line: 2, column: 1 },
          locationSeq: 1,
        },
      },
    });

    useDebugStore.getState().selectSession('s2');
    await flushMicrotasks();

    expect(useDebugStore.getState().selectedSessionIdByProject.p1).toBe('s2');
    expect(ensureStopSourceTab).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's2', projectId: 'p1' }),
      expect.any(Function),
    );
  });

  it('目标 session 没有帧且没有发起源（运行中/未停）→ 不强行打开源码', async () => {
    useDebugStore.getState().registerSession(sessionInfo('s1', 'running'));
    useDebugStore.getState().registerSession(sessionInfo('s2', 'running'));
    ensureStopSourceTab.mockClear();

    useDebugStore.getState().selectSession('s2');
    await flushMicrotasks();

    expect(ensureStopSourceTab).not.toHaveBeenCalled();
  });

  /**
   * 回归：**main 会话切换不了代码文件**。
   *
   * main 会话以 `stopOnEntry: false` 启动，运行中永远没有帧；旧实现「无帧就直接 return」
   * 让切换成了一次纯 store 写入 —— 用户看到 session 变了、编辑器一动不动。修法是用会话的
   * `originSource`（发起调试的那个文件）合成一个位置载体，复用同一条 tab 生命周期。
   */
  it('main 会话没有帧但有发起源 → 用发起源打开源码（不再静默什么都不做）', async () => {
    useDebugStore
      .getState()
      .registerSession(sessionInfo('s-test', 'stopped'), false, 'src/ATest.java');
    useDebugStore
      .getState()
      .registerSession(sessionInfo('s-main', 'running'), false, 'src/App.java');
    ensureStopSourceTab.mockClear();

    useDebugStore.getState().selectSession('s-main');
    await flushMicrotasks();

    expect(ensureStopSourceTab).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p1',
        sessionId: 's-main',
        frame: expect.objectContaining({ sourcePath: 'src/App.java' }),
      }),
      expect.any(Function),
    );
  });

  it('有帧时优先用停点帧，发起源只作为无帧回退', async () => {
    useDebugStore.getState().registerSession(sessionInfo('s1', 'stopped'), false, 'src/App.java');
    const s1 = useDebugStore.getState().sessionsById.s1;
    useDebugStore.setState({
      sessionsById: {
        ...useDebugStore.getState().sessionsById,
        s1: {
          ...s1,
          frames: [{ id: 7, name: 'b', sourcePath: '/proj/b.go', line: 2, column: 1 }],
          selectedFrameId: 7,
        },
      },
    });
    ensureStopSourceTab.mockClear();

    useDebugStore.getState().selectSession('s1');
    await flushMicrotasks();

    expect(ensureStopSourceTab).toHaveBeenCalledWith(
      expect.objectContaining({ frame: expect.objectContaining({ id: 7 }) }),
      expect.any(Function),
    );
  });
});

describe('debugStore.stopSilent — 项目切换静默释放（#14 配套）', () => {
  it('终止 live 会话、标记 terminated，但不打开面板', async () => {
    seedLiveSession('running');
    dapStopSession.mockResolvedValue(undefined);
    await useDebugStore.getState().stopSilent();
    expect(dapStopSession).toHaveBeenCalledWith('s1');
    expect(record().info.status).toBe('terminated');
    // 静默释放不动底部槽位（可见性归 bottomPanelStore，按项目记忆）
    expect(slotOwner('p1')).toBe('debug');
  });

  it('无会话时静默返回，不触碰面板状态', async () => {
    dapStopSession.mockResolvedValue(undefined);
    await useDebugStore.getState().stopSilent();
    expect(dapStopSession).not.toHaveBeenCalled();
    expect(slotOwner('p1')).toBeNull();
  });
});

/**
 * 切片 1+2：**停点代际化 + 位置单写者 + 原子写**。
 *
 * 症状（issue #13）：停点/单步时编辑器有时不跳到当前断点位置（点一下栈帧才定位）。
 * 根因一 = 旧停点的异步链迟到后覆盖新停点（此前只校验 sessionId）；根因二 = 帧与位置
 * 分两次 `set`，出现「新位置 + 旧帧」的可观测中间态。本组用例把两条不变式钉住。
 */
describe('debugStore 停点代际与位置（代际化 / 单写者 / 原子写）', () => {
  const PROJECT = '/proj';
  const JDK_CACHE =
    '/Users/u/.neeko/java-src-cache/jdk-src-21.0.12.1/java.base/java/io/PrintStream.java';
  const JDT_IDENTITY = 'jdt:/java.base/java/io/PrintStream.java';

  function stopFrame(
    id: number,
    line: number,
    name = `frame${id}`,
    sourcePath: string = `${PROJECT}/a.go`,
  ): StackFrameDto {
    return { id, name, sourcePath, line, column: 1 };
  }

  /** 播一次停点并把位置落到 line（供清空类用例做前置）。 */
  async function seedStoppedAt(line: number): Promise<void> {
    seedLiveSession();
    dapStackTrace.mockResolvedValue([stopFrame(1, line)]);
    await useDebugStore.getState().refreshStackAndVars('s1');
  }

  it('[T1] 旧代际迟到不得落地（新链先完成、旧链后完成）', async () => {
    seedLiveSession();
    const older = deferred<StackFrameDto[]>();
    const newer = deferred<StackFrameDto[]>();
    dapStackTrace
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);

    const firstRun = useDebugStore.getState().refreshStackAndVars('s1'); // 旧代际
    const secondRun = useDebugStore.getState().refreshStackAndVars('s1'); // 新代际

    // 关键：新链先完成、旧链后完成 —— 「迟到者」由 deferred 反转兑现顺序构造，
    // 而不是靠 await 次序（后者根本构造不出竞态）。
    newer.resolve([stopFrame(2, 20, 'newer')]);
    await secondRun;
    older.resolve([stopFrame(1, 10, 'older')]);
    await firstRun;

    const s = record();
    expect(s.frames.map((f) => f.id)).toEqual([2]);
    expect(s.selectedFrameId).toBe(2);
    expect(s.location?.line).toBe(20);
  });

  it('[T2] frames 与 location 原子落地（不存在「新 location + 旧 frames」快照）', async () => {
    seedLiveSession();
    const snapshots: { lines: number[]; locationLine: number | null }[] = [];
    const unsubscribe = useDebugStore.subscribe((s) => {
      const current = s.sessionsById.s1;
      snapshots.push({
        lines: current?.frames.map((f) => f.line) ?? [],
        locationLine: current?.location?.line ?? null,
      });
    });

    dapStackTrace.mockResolvedValue([stopFrame(1, 10, 'a')]);
    await useDebugStore.getState().refreshStackAndVars('s1');
    dapStackTrace.mockResolvedValue([stopFrame(2, 20, 'b')]);
    await useDebugStore.getState().refreshStackAndVars('s1');
    unsubscribe();

    // 每一次快照里，位置必须描述同一批帧（否则编辑器会出现「黄线在新停点、位置在旧停点」）。
    const inconsistent = snapshots.filter(
      (snap) => snap.locationLine !== null && snap.lines[0] !== snap.locationLine,
    );
    expect(inconsistent).toEqual([]);
    expect(snapshots.at(-1)).toEqual({ lines: [20], locationLine: 20 });
  });

  it('[T4] 切帧：同一代际内更新位置（规范身份）且 locationSeq+1', async () => {
    seedLiveSession();
    dapStackTrace.mockResolvedValue([
      stopFrame(1, 3, 'caller', `${PROJECT}/src/ArrayTest.java`),
      { id: 2, name: 'PrintStream.println', sourcePath: JDK_CACHE, line: 1167, column: 5 },
    ]);
    await useDebugStore.getState().refreshStackAndVars('s1');

    const generationBefore = record().generation;
    const seqBefore = record().locationSeq;

    await useDebugStore.getState().selectFrame(2, 's1');

    const s = record();
    // 切帧不是新停点事件：代际必须保持，否则在途的变量请求会被整批判死。
    expect(s.generation).toEqual(generationBefore);
    expect(s.selectedFrameId).toBe(2);
    expect(s.locationSeq).toBe(seqBefore + 1);
    // 位置身份必须规范（旧实现写裸 sourcePath，会让黄线与跳转判定分叉）。
    expect(s.location).toEqual({ identity: JDT_IDENTITY, line: 1167, column: 5 });
  });

  it('[T11] 旧停点交给 navigate 的落地许可在新停点到来后失效', async () => {
    seedLiveSession();
    const guards: (() => boolean)[] = [];
    ensureStopSourceTab.mockImplementation(async (req: { isCurrent: () => boolean }) => {
      guards.push(req.isCurrent);
      return 'tab-id';
    });
    const slow = deferred<StackFrameDto[]>();
    dapStackTrace.mockImplementationOnce(() => slow.promise);

    const firstRun = useDebugStore.getState().refreshStackAndVars('s1');
    slow.resolve([stopFrame(1, 10, 'older')]);
    await flushMicrotasks(); // 让旧链推进到「已交给 navigate、内容还在路上」的状态

    expect(guards).toHaveLength(1);
    expect(guards[0]()).toBe(true); // 此刻旧链仍是当前代际

    dapStackTrace.mockResolvedValue([stopFrame(2, 20, 'newer')]);
    await useDebugStore.getState().refreshStackAndVars('s1'); // 新停点
    expect(guards[0]()).toBe(false); // 旧链迟到的内容已无权建 tab / 抢激活

    await firstRun;
  });

  it('[T2] 空栈：帧与位置必须原子清空（序号 +1）', async () => {
    seedLiveSession();
    dapStackTrace.mockResolvedValue([]);
    const seqBefore = record().locationSeq;

    await useDebugStore.getState().refreshStackAndVars('s1');

    const s = record();
    expect(s.frames).toEqual([]);
    expect(s.selectedFrameId).toBeNull();
    expect(s.location).toBeNull();
    expect(s.locationSeq).toBe(seqBefore + 1);
  });

  it('[T12] 变量拉取失败只记日志：不得被误判为栈刷新失败而重试', async () => {
    // 回归锁：变量失败若冒泡到外层 catch，会触发 150ms 重试 + 二次 dapStackTrace + 弹错 ——
    // 而帧与位置已经落地，用户已能看到停点，多出来的重试与报错都是噪音。
    seedLiveSession();
    useNotificationStore.setState({ notifications: [], unreadCount: 0 });
    dapStackTrace.mockResolvedValue([stopFrame(1, 10)]);
    dapVariables.mockRejectedValue(new Error('variables boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await useDebugStore.getState().refreshStackAndVars('s1');

      expect(record().location?.line).toBe(10);
      expect(dapStackTrace).toHaveBeenCalledTimes(1);
      expect(record().consoleLines).toEqual([]);
      expect(useNotificationStore.getState().notifications).toEqual([]);
      expect(warn).toHaveBeenCalledWith('[debug]', expect.stringContaining('variables boom'));
    } finally {
      warn.mockRestore();
    }
  });

  it('[T14] 无代际（未经过 beginStop）时切帧仍写入变量', async () => {
    // 外部评审指出的陷阱回归：`isSameGeneration(null, null) === false`，若切帧的复查直接用它会
    // 把「双方皆无代际」误判为「已变」⇒ 变量静默不写、源码 tab 不打开（attach 到已暂停进程、
    // 测试直接 seed frames+session 等未过 beginStop 的停止态都会踩到）。
    seedLiveSession('stopped');
    patchRecord('s1', {
      frames: [{ id: 1, name: 'f1', sourcePath: '/proj/a.go', line: 3, column: 1 }],
      generation: null,
      variables: [],
    });
    dapVariables.mockResolvedValue([makeVar('v', 0, 'kept')]);

    await useDebugStore.getState().selectFrame(1, 's1');

    expect(record().variables).toEqual([makeVar('v', 0, 'kept')]);
  });

  it('[T15] 切帧期间出现新停点 → 迟到的变量被丢弃', async () => {
    // 锁定外部改动的**意图**：切帧不新开代际，但新停点到达必须让这条链的后续落地失效
    //（DAP 数字帧 id 极易碰撞，单靠 selectedFrameId 会误判为「仍是这一帧」）。
    seedLiveSession();
    dapStackTrace.mockResolvedValue([
      { id: 1, name: 'f1', sourcePath: '/proj/a.go', line: 3, column: 1 },
    ]);
    await useDebugStore.getState().refreshStackAndVars('s1');

    const gate = deferred<VariableDto[]>();
    dapVariables.mockImplementationOnce(() => gate.promise);
    const pending = useDebugStore.getState().selectFrame(1, 's1');

    useDebugStore.getState().beginStop('s1'); // 新停点取代本次切帧
    gate.resolve([makeVar('stale', 0, 'stale')]);
    await pending;

    expect(record().variables).toEqual([]);
  });

  it('[T5] 清空路径（continued / terminated / resetSession）清位置、无效代际且 seq+1', async () => {
    const handler = await subscribeAndGrabDapListener();
    await seedStoppedAt(10);
    const afterContinue = record().locationSeq;
    handler({ payload: { sessionId: 's1', projectId: 'p1', kind: 'continued', body: {} } });
    expect(record().location).toBeNull();
    expect(record().locationSeq).toBe(afterContinue + 1);
    // 运行中不存在有效停点代际：在途旧链必须被判死。
    expect(record().generation).toBeNull();

    await seedStoppedAt(20);
    const afterTerminate = record().locationSeq;
    handler({ payload: { sessionId: 's1', projectId: 'p1', kind: 'terminated', body: {} } });
    expect(record().location).toBeNull();
    expect(record().locationSeq).toBe(afterTerminate + 1);

    await seedStoppedAt(30);
    const afterReset = record().locationSeq;
    useDebugStore.getState().resetSession('s1');
    expect(record().location).toBeNull();
    expect(record().locationSeq).toBe(afterReset + 1);
    expect(record().generation).toBeNull();
  });
});

describe('debugStore 停点链的防御分支（会话丢失 / 重试期间被取代）', () => {
  it('链中途会话丢失 → 不写帧与位置', async () => {
    seedLiveSession();
    const stack = deferred<StackFrameDto[]>();
    dapStackTrace.mockImplementationOnce(() => stack.promise);
    const run = useDebugStore.getState().refreshStackAndVars('s1');

    // 会话在 await 期间结束（但代际未被改写）：applyStop 必须发现 live 已消失并放弃。
    useDebugStore.setState({ sessionsById: {} });
    stack.resolve([{ id: 1, name: 'f1', sourcePath: '/proj/a.go', line: 10, column: 1 }]);
    await run;

    expect(useDebugStore.getState().sessionsById).toEqual({});
  });

  it('重试等待期间代际被取代 → 不再重取栈（防御分支）', async () => {
    seedLiveSession();
    dapStackTrace.mockRejectedValueOnce(new Error('Delve: Dummy thread'));

    vi.useFakeTimers();
    try {
      const run = useDebugStore.getState().refreshStackAndVars('s1');
      await vi.advanceTimersByTimeAsync(100); // 进入 150ms 等待窗口
      useDebugStore.getState().beginStop('s1'); // 新停点取代本次重试
      await vi.advanceTimersByTimeAsync(100); // 越过 150ms
      await run;

      expect(dapStackTrace).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('debugStore.evaluate — 求值上下文', () => {
  it('无 sessionId → 不调用 DAP，也不创建 session record', async () => {
    await useDebugStore.getState().evaluate('1+1');

    expect(dapEvaluate).not.toHaveBeenCalled();
    expect(useDebugStore.getState().sessionsById).toEqual({});
    expect(useDebugStore.getState().projectDiagnostics.p1 ?? []).toEqual([]);
  });

  it('成功 → 依次回显表达式与结果', async () => {
    seedLiveSession();
    dapEvaluate.mockResolvedValue('42');

    await useDebugStore.getState().evaluate('1+41', 's1');

    expect(dapEvaluate).toHaveBeenCalledWith('s1', '1+41', null);
    expect(record().consoleLines.map((l) => [l.kind, l.text])).toEqual([
      ['in', '1+41'],
      ['out', '42'],
    ]);
  });

  it('失败 → 错误进 console（不抛出）', async () => {
    seedLiveSession();
    dapEvaluate.mockRejectedValue(new Error('evaluate boom'));

    await useDebugStore.getState().evaluate('boom', 's1');

    const lines = record().consoleLines;
    expect(lines.map((l) => l.kind)).toEqual(['in', 'err']);
    expect(lines[1].text).toContain('evaluate boom');
  });
});
