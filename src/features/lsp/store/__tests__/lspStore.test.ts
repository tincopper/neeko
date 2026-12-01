// @vitest-environment node
import { listen } from '@tauri-apps/api/event';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import {
  LSP_DIAG_EVENT,
  LSP_PROFILE_EVENT,
  LSP_PROGRESS_EVENT,
  LSP_SESSION_EVENT,
} from '@/shared/events';

import { __resetLspEventStreamForTests } from '../../lspEventStream';
import { useLspStore } from '../lspStore';
import type { LspDiagnostic } from '../types';

type Handler = (event: { payload: Record<string, unknown> }) => void;

const PROJECT = '/tmp/neeko';
const LANG = 'java';

/**
 * 事件名是常量，身份在载荷 `projectPath`（红线 5）—— 所以每条投递都必须带上它，
 * 否则 hub 会当作畸形载荷丢弃（见 `lspEventStream.test.ts`）。
 */
function emit(
  captured: Map<string, Handler>,
  eventName: string,
  payload: Record<string, unknown> | null,
) {
  captured.get(eventName)?.({ payload });
}

describe('lspStore progress tokens', () => {
  let captured: Map<string, Handler>;
  let unlistens: Mock[];

  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    captured = new Map();
    unlistens = [];
    vi.mocked(listen).mockImplementation(((eventName: string, handler: Handler) => {
      captured.set(eventName, handler);
      const unlisten = vi.fn();
      unlistens.push(unlisten);
      return Promise.resolve(unlisten);
    }) as typeof listen);
    useLspStore.setState({ sessions: {}, progressTokens: {} });
  });

  afterEach(() => {
    __resetLspEventStreamForTests();
  });

  it('begin 推 token 并把 ready 会话置 indexing（busy）', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().setSessionState(PROJECT, LANG, { status: 'ready' });

    emit(captured, LSP_PROGRESS_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      token: 'import-1',
      kind: 'begin',
    });

    expect(useLspStore.getState().progressTokens[PROJECT]?.[LANG]).toEqual(['import-1']);
    expect(useLspStore.getState().sessions[PROJECT]?.[LANG]?.status).toBe('indexing');
    unlisten();
  });

  it('多 token 先后 end：非末仍 busy，末 token 才 ready', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().setSessionState(PROJECT, LANG, { status: 'ready' });

    emit(captured, LSP_PROGRESS_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      token: 'import-long',
      kind: 'begin',
    });
    emit(captured, LSP_PROGRESS_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      token: 'validate-short',
      kind: 'begin',
    });

    // 后端短任务 end 先推 session ready：open token 非空时不得覆盖 busy。
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      status: 'ready',
    });
    expect(useLspStore.getState().sessions[PROJECT]?.[LANG]?.status).toBe('indexing');

    emit(captured, LSP_PROGRESS_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      token: 'validate-short',
      kind: 'end',
    });
    expect(useLspStore.getState().progressTokens[PROJECT]?.[LANG]).toEqual(['import-long']);
    expect(useLspStore.getState().sessions[PROJECT]?.[LANG]?.status).toBe('indexing');

    emit(captured, LSP_PROGRESS_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      token: 'import-long',
      kind: 'end',
    });
    expect(useLspStore.getState().progressTokens[PROJECT]?.[LANG]).toEqual([]);
    expect(useLspStore.getState().sessions[PROJECT]?.[LANG]?.status).toBe('ready');
    unlisten();
  });

  it('starting 到达即清空该语言残留 token', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().addProgressToken(PROJECT, LANG, 'stale-token');

    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      status: 'starting',
    });

    expect(useLspStore.getState().progressTokens[PROJECT]?.[LANG]).toEqual([]);
    expect(useLspStore.getState().sessions[PROJECT]?.[LANG]?.status).toBe('starting');
    unlisten();
  });

  it('report 更新 progressPct', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().setSessionState(PROJECT, LANG, { status: 'indexing' });

    emit(captured, LSP_PROGRESS_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      token: 'import-1',
      kind: 'report',
      percentage: 42,
    });

    expect(useLspStore.getState().sessions[PROJECT]?.[LANG]?.progressPct).toBe(42);
    unlisten();
  });

  it('同一项目重复订阅不新增 IPC 监听（每事件一次，AC5）', () => {
    const first = useLspStore.getState().subscribeToProject(PROJECT);
    const second = useLspStore.getState().subscribeToProject(PROJECT);

    // 同步返回 unlisten（不是 Promise）：订阅不依赖 IPC 往返。
    expect(typeof first).toBe('function');
    expect(typeof second).toBe('function');
    // session / progress / profile / diagnostics —— 两轮订阅仍是 4 次 listen。
    expect(listen).toHaveBeenCalledTimes(4);

    first();
    second();
  });

  it('unsubscribe 一并注销 progress 监听', async () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    // session + progress + profile + diagnostics 四路订阅（事件名都是常量）
    expect(captured.has(LSP_SESSION_EVENT)).toBe(true);
    expect(captured.has(LSP_PROGRESS_EVENT)).toBe(true);
    expect(captured.has(LSP_PROFILE_EVENT)).toBe(true);
    expect(captured.has(LSP_DIAG_EVENT)).toBe(true);

    // 真实 Tauri 的注册是异步 IPC：等句柄落地后再断言注销对称性。
    await Promise.resolve();
    unlisten();
    expect(unlistens).toHaveLength(4);
    for (const fn of unlistens) expect(fn).toHaveBeenCalledTimes(1);
  });
});

/**
 * 诊断切片（design.md D3 单写点）：lspStore 直采 `lsp-diagnostics` 事件建立 uri 键控
 * 状态；CM squiggle 走 lsp-client 独立消费同一事件流，互不转发。
 * publishDiagnostics 语义 = 整体替换该 uri 的诊断（非合并）。
 */
describe('lspStore diagnostics slice (D3 single write point)', () => {
  let captured: Map<string, Handler>;
  let unlistens: Mock[];

  /** 构造一条最小合法诊断（LSP 行号 0-based）。 */
  function diag(line: number, severity: number | null = 1, message = 'boom'): LspDiagnostic {
    return {
      range: { start: { line, character: 0 }, end: { line, character: 4 } },
      severity,
      message,
      source: 'test-ls',
    };
  }

  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    captured = new Map();
    unlistens = [];
    vi.mocked(listen).mockImplementation(((eventName: string, handler: Handler) => {
      captured.set(eventName, handler);
      // unlisten 语义对齐真实 Tauri：反注册后事件不再投递到 handler
      const unlisten = vi.fn(() => {
        captured.delete(eventName);
      });
      unlistens.push(unlisten);
      return Promise.resolve(unlisten);
    }) as typeof listen);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    useLspStore.setState({
      sessions: {},
      progressTokens: {},
      diagnosticsByProject: {},
    });
  });

  afterEach(() => {
    vi.mocked(console.warn).mockRestore();
    __resetLspEventStreamForTests();
  });

  it('setProjectDiagnostics replaces the uri slice wholesale (publishDiagnostics semantics)', () => {
    const { setProjectDiagnostics } = useLspStore.getState();
    setProjectDiagnostics(PROJECT, 'file:///a.ts', [diag(0), diag(1)]);
    setProjectDiagnostics(PROJECT, 'file:///b.ts', [diag(2)]);
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]['file:///a.ts']).toHaveLength(2);

    // 同 uri 二次推送 → 整体替换，不是合并追加
    setProjectDiagnostics(PROJECT, 'file:///a.ts', [diag(9, 2, 'fresh')]);
    const byUri = useLspStore.getState().diagnosticsByProject[PROJECT];
    expect(byUri['file:///a.ts']).toEqual([diag(9, 2, 'fresh')]);
    // 其他 uri 不受影响
    expect(byUri['file:///b.ts']).toHaveLength(1);
  });

  it('empty diagnostics array clears the uri entry (empty replace)', () => {
    const { setProjectDiagnostics } = useLspStore.getState();
    setProjectDiagnostics(PROJECT, 'file:///a.ts', [diag(0)]);
    setProjectDiagnostics(PROJECT, 'file:///a.ts', []);
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]['file:///a.ts']).toEqual([]);
  });

  it('diagnostics stay isolated across projects', () => {
    const { setProjectDiagnostics } = useLspStore.getState();
    setProjectDiagnostics('/p1', 'file:///x.rs', [diag(0)]);
    setProjectDiagnostics('/p2', 'file:///x.rs', [diag(1)]);
    // p1 再推 → 只动 p1 键，p2 原样（#14 同类门控：跨项目不串）
    setProjectDiagnostics('/p1', 'file:///x.rs', [diag(2), diag(3)]);
    expect(useLspStore.getState().diagnosticsByProject['/p1']['file:///x.rs']).toHaveLength(2);
    expect(useLspStore.getState().diagnosticsByProject['/p2']['file:///x.rs']).toHaveLength(1);
  });

  it('subscribeToProject feeds diagnostics events into the slice (whole replacement)', async () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    emit(captured, LSP_DIAG_EVENT, {
      projectPath: PROJECT,
      uri: 'file:///a.go',
      diagnostics: [diag(0)],
    });
    // 同 uri 第二次推送 → 替换为最新（两条），证明订阅链路直写切片
    emit(captured, LSP_DIAG_EVENT, {
      projectPath: PROJECT,
      uri: 'file:///a.go',
      diagnostics: [diag(1), diag(2)],
    });
    // P1 突发收敛：emit 进 microtask 缓冲，等一次 flush 后再断言
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]['file:///a.go']).toHaveLength(2);
    unlisten();
  });

  it('events_for_a_foreign_project_do_not_touch_this_projects_slice', async () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);

    // 同一事件名（常量）上，别的项目的载荷必须被 hub 过滤掉 —— 这是「路径不再进
    // 事件名」后跨项目隔离的唯一保证（G3/AC4）。
    emit(captured, LSP_DIAG_EVENT, {
      projectPath: '/somewhere/else',
      uri: 'file:///a.go',
      diagnostics: [diag(0)],
    });
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: '/somewhere/else',
      languageId: LANG,
      status: 'stopped',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(useLspStore.getState().diagnosticsByProject[PROJECT]).toBeUndefined();
    expect(useLspStore.getState().sessions[PROJECT]).toBeUndefined();
    unlisten();
  });

  it('malformed diagnostics payloads are discarded with a warning (parse tolerance)', async () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    // 先落一条合法事件作为基线
    emit(captured, LSP_DIAG_EVENT, {
      projectPath: PROJECT,
      uri: 'file:///ok.go',
      diagnostics: [diag(0)],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const before = useLspStore.getState().diagnosticsByProject[PROJECT];

    // 过了 hub 过滤（带 projectPath）但形状损坏：缺 uri / diagnostics 非数组
    emit(captured, LSP_DIAG_EVENT, { projectPath: PROJECT, diagnostics: [diag(1)] });
    emit(captured, LSP_DIAG_EVENT, {
      projectPath: PROJECT,
      uri: 'file:///x.go',
      diagnostics: 'nope',
    });

    // 单事件损坏不污染状态：基线原样
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]).toBe(before);
    expect(console.warn).toHaveBeenCalledTimes(2);
    unlisten();
  });

  it('payloads without projectPath never reach the slice (hub drops them)', async () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    emit(captured, LSP_DIAG_EVENT, null);
    emit(captured, LSP_DIAG_EVENT, { uri: 'file:///x.go', diagnostics: [diag(0)] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(useLspStore.getState().diagnosticsByProject[PROJECT]).toBeUndefined();
    unlisten();
  });

  it('session stopped clears the project diagnostics; other statuses do not', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().setProjectDiagnostics(PROJECT, 'file:///a.go', [diag(0)]);

    emit(captured, LSP_SESSION_EVENT, { projectPath: PROJECT, languageId: 'go', status: 'ready' });
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]).toBeDefined();

    // 会话结束（stopped = 后端进程退出/关闭的终态）→ projectPath 键整体清除
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: 'go',
      status: 'stopped',
    });
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]).toBeUndefined();
    unlisten();
  });

  it('崩溃（error）是终态：诊断副本必须整体失效', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().setProjectDiagnostics(PROJECT, 'file:///a.go', [diag(0)]);

    // 进程崩溃 = 会话终态（design.md M1 矩阵「会话结束 → 整体清除」）：
    // 死掉的服务器不会再推送，留着就是永久陈旧波浪线。
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: 'go',
      status: 'error',
      message: 'gopls exited unexpectedly',
    });
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]).toBeUndefined();
    unlisten();
  });

  it('新会话 starting 清空上一会话诊断（重启不残留陈旧事实）', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().setProjectDiagnostics(PROJECT, 'file:///stale.go', [diag(0)]);

    // 重启 = 替换而非结束：后端不推 stopped（避免 chip 闪断），诊断失效
    // 必须挂在「新会话起点」上，否则旧会话的事实会一直留着。
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: 'go',
      status: 'starting',
    });
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]).toBeUndefined();
    unlisten();
  });

  it('diagnostics stop flowing after unsubscribe (register/release symmetric)', async () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    unlisten();
    await Promise.resolve();

    emit(captured, LSP_DIAG_EVENT, {
      projectPath: PROJECT,
      uri: 'file:///a.go',
      diagnostics: [diag(0)],
    });
    expect(useLspStore.getState().diagnosticsByProject[PROJECT]).toBeUndefined();
  });
});

/**
 * M2 会话健康度（design.md §M2）：
 * 生命周期事件 `lsp-session` → sessions 切片。
 * 错误矩阵要求「重复事件幂等（同 phase 重放不闪烁）」。
 */
describe('lspStore session health (M2)', () => {
  let captured: Map<string, Handler>;
  let unlistens: Mock[];

  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    captured = new Map();
    unlistens = [];
    vi.mocked(listen).mockImplementation(((eventName: string, handler: Handler) => {
      captured.set(eventName, handler);
      const unlisten = vi.fn(() => {
        captured.delete(eventName);
      });
      unlistens.push(unlisten);
      return Promise.resolve(unlisten);
    }) as typeof listen);
    useLspStore.setState({ sessions: {}, progressTokens: {}, diagnosticsByProject: {} });
  });

  afterEach(() => {
    __resetLspEventStreamForTests();
  });

  it('error 事件写入 error 状态并携带 message（崩溃重试入口的数据源）', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      status: 'error',
      message: 'gopls exited unexpectedly',
    });

    const session = useLspStore.getState().sessions[PROJECT]?.[LANG];
    expect(session?.status).toBe('error');
    expect(session?.statusMessage).toBe('gopls exited unexpectedly');
    unlisten();
  });

  it('同 phase 重复事件幂等：ready 重放不抖动状态', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().setSessionState(PROJECT, LANG, { status: 'ready' });

    // 同 phase 重复推送（后端并发路径可能重放）→ 状态不变，不产生中间态
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      status: 'ready',
      message: 'running',
    });
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      status: 'ready',
      message: 'running',
    });

    const after = useLspStore.getState().sessions[PROJECT]?.[LANG];
    expect(after?.status).toBe('ready');
    expect(after?.statusMessage).toBe('running');
    expect(after?.progressPct).toBeUndefined();
    unlisten();
  });

  it('error 后收到 starting（重试）→ 会话回到 starting 并清空残留 token', () => {
    const unlisten = useLspStore.getState().subscribeToProject(PROJECT);
    useLspStore.getState().addProgressToken(PROJECT, LANG, 'stale');
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      status: 'error',
      message: 'spawn failed',
    });
    expect(useLspStore.getState().sessions[PROJECT]?.[LANG]?.status).toBe('error');

    // 重试入口触发 restart → 新会话 starting 事件
    emit(captured, LSP_SESSION_EVENT, {
      projectPath: PROJECT,
      languageId: LANG,
      status: 'starting',
    });
    expect(useLspStore.getState().sessions[PROJECT]?.[LANG]?.status).toBe('starting');
    expect(useLspStore.getState().progressTokens[PROJECT]?.[LANG]).toEqual([]);
    unlisten();
  });

  it('会话事件名是常量，与 Rust 端镜像一致（红线 5：单侧改名即红）', () => {
    // Rust 端 `LSP_SESSION_EVENT` 由 types.rs 单测钉死字面量 `lsp-session`；
    // 本测试钉死前端镜像，两端任何一侧漂移都会红。
    expect(LSP_SESSION_EVENT).toBe('lsp-session');
  });
});
