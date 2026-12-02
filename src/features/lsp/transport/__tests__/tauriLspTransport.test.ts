// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LSP_APPLY_EDIT_EVENT, LSP_DIAG_EVENT, LSP_PROGRESS_EVENT } from '@/shared/events';

import { __resetLspEventStreamForTests } from '../../lspEventStream';
import { TauriLspTransport } from '../tauriLspTransport';

// 该模块被 vi.mock 替换；这里取回 mock 实例，供探针用例注入 completion 响应。

// 捕获 Tauri listen 注册的 (eventName, handler)，供测试触发服务端推送。
// 事件名现在是**常量**：同一项目下所有 transport 共享一次 listen，由载荷的
// `projectPath` 分流（见 `lspEventStream.test.ts`）。
const listenHandlers: Record<string, (event: { payload: unknown }) => void> = {};

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((eventName: string, handler: (event: { payload: unknown }) => void) => {
    listenHandlers[eventName] = handler;
    return Promise.resolve(() => {
      delete listenHandlers[eventName];
    });
  }),
}));

// 工厂会被提升：mock 实例必须用 `vi.hoisted()` 创建，测试体再注入一次性响应。
// （不直接 import `@tauri-apps/api/core` —— 仓库 eslint 禁止绕过特性 API 封装。）
const { invokeMock, addNotificationMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(() => Promise.resolve('{}')),
  // 通知中心是**唯一**用户可见的「失败上报」面（chip 由后端事件驱动）：
  // 用例必须数它的调用次数，故 mock 实例要稳定（每次 getState 返回同一个 fn）。
  addNotificationMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

// 真实契约是 `safeUnlisten(unlisten) => () => void`（返回注销函数，调用方负责调用）。
// mock 必须同形态：返回 `fn` 本身 —— 写成 `fn()` 会**立刻执行**并返回 undefined，
// 让 `safeUnlisten(u)()` 变成「调用 undefined」，从而掩盖被测的注销时机。
vi.mock('@/shared/utils/safeUnlisten', () => ({
  safeUnlisten: (fn: () => void) => fn,
}));

vi.mock('@/shared/store/notificationStore', () => ({
  useNotificationStore: { getState: () => ({ addNotification: addNotificationMock }) },
}));

describe('TauriLspTransport — 服务端推送必须补全 JSON-RPC 信封', () => {
  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
  });

  it('diagnostics 推送被包装为 textDocument/publishDiagnostics 通知', async () => {
    const transport = new TauriLspTransport('/proj', 'go');
    const received: string[] = [];
    transport.subscribe((message) => received.push(message));
    await Promise.resolve(); // listen 注册是异步的

    listenHandlers[LSP_DIAG_EVENT]?.({
      payload: {
        projectPath: '/proj',
        uri: 'file:///proj/cmd/agent/main_test.go',
        diagnostics: [
          {
            range: { start: { line: 55, character: 12 }, end: { line: 55, character: 15 } },
            severity: 1,
            message: 'undefined: fmt',
            source: 'compiler',
            code: 'UndeclaredName',
          },
        ],
      },
    });

    expect(received).toHaveLength(1);
    const message = JSON.parse(received[0]);
    expect(message.jsonrpc).toBe('2.0');
    expect(message.method).toBe('textDocument/publishDiagnostics');
    expect(message.params.uri).toBe('file:///proj/cmd/agent/main_test.go');
    expect(message.params.diagnostics[0].code).toBe('UndeclaredName');
    // 身份字段只用于路由，不进 JSON-RPC 载荷（lsp-client 不认识它）。
    expect(message.params.projectPath).toBeUndefined();
  });

  it('不再把 lsp-progress 事件转发成 JSON-RPC 进度通知', async () => {
    // `@codemirror/lsp-client` 的 dist 内没有任何进度通知消费点（实测零命中）：这个转发
    // 只是每个 transport 多订阅一次事件。本断言防止它无声回来 —— 真要恢复，必须先有
    // 消费实现并同步改本用例。Rust 侧的 `LSP_PROGRESS_EVENT` 事件**保留**：
    // `lspStore` 的 busy 投影订阅的正是它（另一条监听）。
    const transport = new TauriLspTransport('/proj', 'go');
    transport.subscribe(() => {});
    await Promise.resolve();

    expect(listenHandlers[LSP_PROGRESS_EVENT]).toBeUndefined();
    expect(listenHandlers[LSP_DIAG_EVENT]).toBeDefined();
    expect(listenHandlers[LSP_APPLY_EDIT_EVENT]).toBeDefined();
  });

  it('a_foreign_projects_diagnostics_are_ignored', async () => {
    // 同一事件名（常量）上并存两个项目：各自只收到 `payload.projectPath` 命中的诊断。
    const mine = new TauriLspTransport('/proj', 'go');
    const other = new TauriLspTransport('/other', 'go');
    const mineMessages: string[] = [];
    const otherMessages: string[] = [];
    mine.subscribe((m) => mineMessages.push(m));
    other.subscribe((m) => otherMessages.push(m));
    await Promise.resolve();

    listenHandlers[LSP_DIAG_EVENT]?.({
      payload: { projectPath: '/other', uri: 'file:///other/a.go', diagnostics: [] },
    });
    expect(otherMessages).toHaveLength(1);
    expect(mineMessages).toHaveLength(0);

    listenHandlers[LSP_DIAG_EVENT]?.({
      payload: { projectPath: '/proj', uri: 'file:///proj/a.go', diagnostics: [] },
    });
    expect(otherMessages).toHaveLength(1);
    expect(mineMessages).toHaveLength(1);
  });
});

/**
 * 自动导包 DEV 探针（集成侧）：确认「响应侧摘要」真的接上了，并钉住 id 集合的有界性
 * （未回包的请求不得让集合无界增长 —— 常驻应用内存卫生）。
 * 纯函数摘要的用例住 `lspCompletionProbe.test.ts`（随 `lspCompletionProbe.ts` 搬移）。
 */
describe('completion 探针（DEV）', () => {
  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
  });

  it('匹配到 completion 响应时打印 additionalTextEdits 摘要', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    invokeMock.mockResolvedValueOnce(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        result: [{ label: 'Println', additionalTextEdits: [{ newText: 'import "fmt"' }] }],
      }),
    );

    const transport = new TauriLspTransport('/proj', 'go');
    transport.send(
      JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'textDocument/completion', params: {} }),
    );
    await vi.waitFor(() => {
      expect(info).toHaveBeenCalledWith(
        expect.stringContaining('with-additionalTextEdits=1'),
        expect.anything(),
        expect.anything(),
      );
    });
    info.mockRestore();
  });

  it('超过上限后淘汰最旧 id：最新请求仍可被摘要（集合有界）', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const transport = new TauriLspTransport('/proj', 'go');

    // 65 个未回包请求（上限 64）→ 最旧的 id=1 被淘汰
    for (let id = 1; id <= 65; id++) {
      transport.send(
        JSON.stringify({ jsonrpc: '2.0', id, method: 'textDocument/completion', params: {} }),
      );
    }

    // 最新 id（65）仍被摘要
    invokeMock.mockResolvedValueOnce(JSON.stringify({ jsonrpc: '2.0', id: 65, result: [] }));
    transport.send(
      JSON.stringify({ jsonrpc: '2.0', id: 65, method: 'textDocument/completion', params: {} }),
    );
    await vi.waitFor(() => {
      expect(info).toHaveBeenCalledWith(
        expect.stringContaining('with-additionalTextEdits=0'),
        [],
        expect.anything(),
      );
    });

    info.mockRestore();
  });
});

describe('TauriLspTransport — 诊断推送必须带 version', () => {
  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
  });

  /// lsp-client 的版本门是 `params.version != file.version 即丢弃`：诊断坐标属于哪一版
  /// 文本全靠它。后端事件里带 version 时必须原样透传，否则旧版本的诊断会被按当前文本
  /// 套用（波浪线整体偏移，2026-09-21 实测）。
  it('后端事件里的 version 进入 publishDiagnostics 通知', async () => {
    const transport = new TauriLspTransport('/proj', 'rust');
    const received: string[] = [];
    transport.subscribe((message) => received.push(message));
    await Promise.resolve();

    listenHandlers[LSP_DIAG_EVENT]?.({
      payload: {
        projectPath: '/proj',
        uri: 'file:///proj/src/main.rs',
        diagnostics: [],
        version: 14,
      },
    });

    const params = (JSON.parse(received[0]) as { params: { version?: number } }).params;
    expect(params.version).toBe(14);
  });

  /// 服务器没声明版本（`null` / 缺字段）时不得写进 `null`：lsp-client 对显式 `null` 与
  /// 缺失同样不拦截，但显式 `null` 会让载荷含义含糊（协议里 version 是可选 number）。
  it('version 缺失/为 null 时不产出该字段', async () => {
    const transport = new TauriLspTransport('/proj', 'rust');
    const received: string[] = [];
    transport.subscribe((message) => received.push(message));
    await Promise.resolve();

    listenHandlers[LSP_DIAG_EVENT]?.({
      payload: {
        projectPath: '/proj',
        uri: 'file:///proj/src/main.rs',
        diagnostics: [],
        version: null,
      },
    });

    const params = JSON.parse(received[0]).params as Record<string, unknown>;
    expect('version' in params).toBe(false);
    expect(params.uri).toBe('file:///proj/src/main.rs');
  });
});

describe('TauriLspTransport — 销毁后停止投递', () => {
  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
  });

  /**
   * 订阅现在是**同步**的（hub 已持有应用级监听），所以「destroy 早于 listen resolve」
   * 这个竞态不再存在 —— 该用例随 in-flight 注销分支一起删除。留下的契约是：
   * `destroy()` 之后本 transport 的回调**零调用**。
   */
  it('destroy_stops_delivery', async () => {
    const transport = new TauriLspTransport('/proj', 'rust');
    const received: string[] = [];
    transport.subscribe((message) => received.push(message));
    await Promise.resolve();

    listenHandlers[LSP_DIAG_EVENT]?.({
      payload: { projectPath: '/proj', uri: 'file:///proj/a.rs', diagnostics: [] },
    });
    expect(received).toHaveLength(1);

    transport.destroy();
    listenHandlers[LSP_DIAG_EVENT]?.({
      payload: { projectPath: '/proj', uri: 'file:///proj/a.rs', diagnostics: [] },
    });
    expect(received).toHaveLength(1);
  });

  /**
   * 反方向也要挡住：`destroy()` 之后再 `subscribe()` 不得注册任何监听。
   * 旧实现靠 `.then` 里的 `destroyed` 判断兜住这个顺序（当时订阅是异步的）；
   * 订阅同步化后那个分支消失了，闸必须留在入口 —— 否则句柄无人持有、监听器永久泄漏。
   */
  it('subscribing_after_destroy_registers_nothing', () => {
    const transport = new TauriLspTransport('/proj', 'rust');
    transport.destroy();
    transport.subscribe(() => {});

    expect(listenHandlers[LSP_DIAG_EVENT]).toBeUndefined();
    expect(listenHandlers[LSP_APPLY_EDIT_EVENT]).toBeUndefined();
  });
});

describe('TauriLspTransport — 失败必须即时 / 可归属 / 只报一次', () => {
  const request = (id: number | string, method = 'textDocument/hover'): string =>
    JSON.stringify({ jsonrpc: '2.0', id, method, params: {} });

  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue('{}');
    for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
  });

  // 本组用例会临时把 invoke 改成 reject：必须还原，避免污染同文件后续用例。
  afterEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue('{}');
  });

  /// I2（归属）：`id: null` 对请求非法 —— lsp-client 按 `r.id == value.id` 匹配，
  /// 匹配不到就把请求挂到自己的 15s 超时（错误原因丢失）。失败必须回**原 id**。
  it('a_failed_request_rejects_with_its_own_id', async () => {
    invokeMock.mockRejectedValueOnce(new Error('lua-language-server not found'));
    const transport = new TauriLspTransport('/proj', 'lua');
    const received: string[] = [];
    transport.subscribe((m) => received.push(m));

    transport.send(request(1, 'initialize'));

    await vi.waitFor(() => expect(received).toHaveLength(1));
    const response = JSON.parse(received[0]) as {
      jsonrpc: string;
      id: unknown;
      error: { code: number; message: string };
    };
    expect(response.jsonrpc).toBe('2.0');
    expect(response.id).toBe(1);
    expect(response.error.code).toBe(-32603);
    expect(response.error.message).toContain('lua-language-server not found');
  });

  /// falsy 陷阱：`id: 0` 是合法请求 id（客户端从 0 开始发号）。
  /// `if (!id) return` 之类的写法会把它当成「无 id」而静默丢掉归属。
  it('id_zero_is_attributed', async () => {
    invokeMock.mockRejectedValueOnce(new Error('spawn failed'));
    const transport = new TauriLspTransport('/proj', 'lua');
    const received: string[] = [];
    transport.subscribe((m) => received.push(m));

    transport.send(request(0));

    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect((JSON.parse(received[0]) as { id: unknown }).id).toBe(0);
  });

  /// 通知没有响应通道：合成 `id: null` 的 error 响应只会让客户端
  /// warn「response for non-existent request null」——零响应才是正确行为。
  it('a_failed_notification_synthesizes_nothing', async () => {
    invokeMock.mockRejectedValueOnce(new Error('spawn failed'));
    const transport = new TauriLspTransport('/proj', 'lua');
    const received: string[] = [];
    transport.subscribe((m) => received.push(m));

    transport.send(JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: {} }));

    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(received).toEqual([]);
  });

  /// I3（一次可见）：失败的用户可见面是**状态栏 chip + View Logs**（后端
  /// `lsp-session` error 事件驱动）。transport 自己再发一条通知就是同一次失败的两个
  /// 提示（2026-12-02 真机：`LSP Connection Error` 与全局 `Frontend Error` 内容逐字相同）。
  it('a_send_failure_adds_no_notification_of_its_own', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    invokeMock.mockRejectedValue(new Error('lua-language-server not found'));
    const transport = new TauriLspTransport('/proj', 'lua');
    transport.subscribe(() => {});

    transport.send(request(1));
    transport.send(request(2));
    transport.send(request(3));

    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(3));
    expect(addNotificationMock).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe('TauriLspTransport — 销毁后不得再写服务器', () => {
  beforeEach(() => {
    __resetLspEventStreamForTests();
    vi.clearAllMocks();
    for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
  });

  /// destroy() 只清订阅；若不设闸，被插件僵尸 client 仍可把 didOpen/didChange
  /// 写进后端**仍活着**的会话（会话按 project+language 复用），用自己那套版本号
  /// 覆盖真实文档状态 → 服务器报 duplicate DidOpenTextDocument 后停止分析。
  it('destroy 之后的 send 一律丢弃（不触发 IPC）', async () => {
    const transport = new TauriLspTransport('/proj', 'rust');
    await Promise.resolve();

    transport.send(
      JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/didChange', params: {} }),
    );
    expect(invokeMock).toHaveBeenCalledTimes(1);

    transport.destroy();
    transport.send(
      JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/didChange', params: {} }),
    );
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
