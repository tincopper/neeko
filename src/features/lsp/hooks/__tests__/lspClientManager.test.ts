import { setDiagnostics } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 共享 client / transport 需要活体运行时：mock 掉，只验证"回调按视图注入"这一契约。
const { MockLSPClient, MockTransport } = vi.hoisted(() => {
  class MockTransport {
    static instances: MockTransport[] = [];
    destroy = vi.fn();
    constructor() {
      MockTransport.instances.push(this);
    }
  }

  class MockLSPClient {
    /** 捕获装配传入的扩展（供「linter 波浪线渲染器在位」行为测试使用）。 */
    static lastExtensions: unknown[] = [];
    /** 新建过的 client（用例据此断言「失败后不复用」）。 */
    static instances: MockLSPClient[] = [];
    /** `connect` 行为：`fail` = initialize 立即 reject（服务器不可用现场）。 */
    static connectBehavior: 'ok' | 'fail' = 'ok';
    /** workspace 存根：重挂容忍补丁会包装其 openFile。 */
    workspace = {
      getFile: () => null,
      closeFile: () => {},
      openFile: () => {},
    };
    serverCapabilities = {};
    initializing: Promise<null> = Promise.resolve(null);
    constructor(options: { extensions?: unknown[] } = {}) {
      MockLSPClient.lastExtensions = options.extensions ?? [];
      MockLSPClient.instances.push(this);
    }
    connect(): void {
      if (MockLSPClient.connectBehavior === 'fail') {
        this.initializing = Promise.reject(
          new Error('initialize failed: lua-language-server not found'),
        );
      }
    }
    request(): Promise<null> {
      return Promise.resolve(null);
    }
    plugin(): [] {
      return [];
    }
  }
  return { MockLSPClient, MockTransport };
});
vi.mock('@codemirror/lsp-client', () => ({
  LSPClient: MockLSPClient,
  // 形状必须与真实 `serverDiagnostics()` 一致：我们的护栏扩展会包装它的
  // `notificationHandlers['textDocument/publishDiagnostics']`。
  serverDiagnostics: () => ({
    notificationHandlers: { 'textDocument/publishDiagnostics': () => false },
  }),
  signatureHelp: () => [],
}));
// 路径相对**本测试文件**解析（vitest 语义）：从 `hooks/__tests__/` 上两级才到 `lsp/`。
// 写成 `../transport/...` 会指到一个不存在的路径 —— mock 静默失效，池销毁打到真实 transport。
vi.mock('../../transport/tauriLspTransport', () => ({
  TauriLspTransport: MockTransport,
}));

import { applyBackendExtensionMap, getLspLanguageId } from '@/features/lsp/api/languageMap';

import {
  DEFAULT_LSP_REQUEST_TIMEOUT_MS,
  acquireLspPlugin,
  annotateLspRequestErrors,
  lspClientTimeout,
  lspMethodLabel,
  lspRequestTimeoutMessage,
  makeWorkspaceTolerantToRemount,
  type LspPluginHandle,
} from '../lspClientManager';
import { jdtLinkHandlerFacet, withJdtLinkHandler } from '../lspHoverExtension';

/**
 * 句柄回收：`release` 绑定到**本次 acquire**（失效后是 no-op）。用例结束统一归还，
 * 避免池里留下引用导致 idle 销毁定时器跨用例残留。
 */
const openHandles: LspPluginHandle[] = [];

function acquire(projectPath: string, languageId: string, fileUri: string): LspPluginHandle {
  const handle = acquireLspPlugin(projectPath, languageId, fileUri);
  openHandles.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) handle.release();
});

describe('lspClientTimeout', () => {
  afterEach(() => {
    applyBackendExtensionMap([]);
  });

  it('未声明的服务器走通用默认', () => {
    expect(lspClientTimeout('rust')).toBe(DEFAULT_LSP_REQUEST_TIMEOUT_MS);
    expect(lspClientTimeout('go')).toBe(DEFAULT_LSP_REQUEST_TIMEOUT_MS);
  });

  /// 红线 15 的消费侧护栏：**任意**插件在后端声明超时即生效 —— 前端没有语言列表。
  /// 用虚构语言（而非 java）断言，任何"照 languageId 抄一个分支"的实现都会挂。
  it('插件声明的超时对任意 languageId 生效（非按语言硬编码）', () => {
    applyBackendExtensionMap([
      {
        extension: 'ml',
        languageId: 'mylang',
        serverName: 'mls',
        isCustom: true,
        requestTimeoutMs: 42_000,
      },
    ]);
    expect(lspClientTimeout('mylang')).toBe(42_000);
  });

  it('同一次 apply 是整体替换（旧声明不残留）', () => {
    applyBackendExtensionMap([
      {
        extension: 'ml',
        languageId: 'mylang',
        serverName: 'mls',
        isCustom: true,
        requestTimeoutMs: 42_000,
      },
    ]);
    applyBackendExtensionMap([]);
    expect(lspClientTimeout('mylang')).toBe(DEFAULT_LSP_REQUEST_TIMEOUT_MS);
  });

  /// 同一份后端 extension map 既驱动语言解析、又驱动超时 —— 单一数据源，不漂移。
  it('同一份后端 map 同时服务于语言解析与超时', () => {
    applyBackendExtensionMap([
      {
        extension: 'ml',
        languageId: 'mylang',
        serverName: 'mls',
        isCustom: true,
        requestTimeoutMs: 9_000,
      },
    ]);
    expect(getLspLanguageId('a.ml')).toBe('mylang');
    expect(lspClientTimeout('mylang')).toBe(9_000);
  });
});

describe('lspMethodLabel', () => {
  it('映射常见 LSP 方法到友好功能名（英文）', () => {
    expect(lspMethodLabel('textDocument/hover')).toBe('Hover');
    expect(lspMethodLabel('textDocument/definition')).toBe('Go to Definition');
    expect(lspMethodLabel('textDocument/references')).toBe('Find References');
    expect(lspMethodLabel('textDocument/completion')).toBe('Code Completion');
  });

  it('未命中回退原始方法名', () => {
    expect(lspMethodLabel('textDocument/unknownThing')).toBe('textDocument/unknownThing');
  });
});

describe('lspRequestTimeoutMessage', () => {
  it('裸 "Request timed out" 附上功能名', () => {
    expect(
      lspRequestTimeoutMessage('textDocument/definition', new Error('Request timed out')),
    ).toBe('LSP request timed out (Go to Definition)');
  });

  it('非超时错误原样放行（返回 null）', () => {
    expect(
      lspRequestTimeoutMessage('textDocument/definition', new Error('server crashed')),
    ).toBeNull();
    expect(lspRequestTimeoutMessage('textDocument/definition', 'not an error')).toBeNull();
    expect(lspRequestTimeoutMessage('textDocument/definition', null)).toBeNull();
  });
});

describe('withJdtLinkHandler — jdt 链接回调按视图注入（共享 client 不持有宿主闭包）', () => {
  const HANDLER_A = (): void => {};
  const HANDLER_B = (): void => {};

  it('同一 project+language 的两个文件各拿到自己的回调（不再"首建捕获"）', () => {
    // 回归：曾把回调挂在共享 client 上（pool 工厂只跑一次）→ 只有首个 tab 的回调
    // 生效，其余 tab 的 hover 会带着首个 tab 的 projectId/filePath 跳转。
    const pluginA = acquire('/p', 'java', 'file:///p/A.java').extension;
    const pluginB = acquire('/p', 'java', 'file:///p/B.java').extension;
    const stateA = EditorState.create({ extensions: withJdtLinkHandler(pluginA, HANDLER_A) });
    const stateB = EditorState.create({ extensions: withJdtLinkHandler(pluginB, HANDLER_B) });

    expect(stateA.facet(jdtLinkHandlerFacet)).toBe(HANDLER_A);
    expect(stateB.facet(jdtLinkHandlerFacet)).toBe(HANDLER_B);
  });

  it('未传回调 → facet 为空（调用方按缺失处理，不误跳）', () => {
    const plugin = acquire('/p2', 'java', 'file:///p2/C.java').extension;
    const state = EditorState.create({ extensions: withJdtLinkHandler(plugin) });

    expect(state.facet(jdtLinkHandlerFacet)).toBeUndefined();
  });

  it('client 池不接受宿主回调（编译期无入口 → 不存在"首个 tab 独占"通道）', () => {
    // 契约锚点：acquireLspPlugin 签名不含任何回调参数。`extension` = 本视图的两件东西：
    // client 自己的插件（mock 为 []）+ 按 view 归属的组字 settle 同步订阅；
    // 宿主扩展仍由视图侧组装。
    const extension = acquire('/p2', 'java', 'file:///p2/C.java').extension as unknown[];
    expect(extension).toHaveLength(2);
    expect(extension[0]).toEqual([]);
  });
});

describe('annotateLspRequestErrors — JSON-RPC 错误必须变成 Error', () => {
  /** `request` 只被包装，不需要真实 client：形状契约只有「有 request 方法」。 */
  type RequestOnlyClient = { request: (method: string, params: unknown) => Promise<unknown> };

  function wrap(request: RequestOnlyClient['request']): RequestOnlyClient {
    const client: RequestOnlyClient = { request };
    annotateLspRequestErrors(client as unknown as Parameters<typeof annotateLspRequestErrors>[0]);
    return client;
  }

  /// 真实服务器回 error 时 lsp-client 把 `value.error`（**普通对象**）直接 reject：
  /// 消费侧 `err instanceof Error` 恒 false、`String(err)` 得到 `[object Object]`。
  /// 全局错误提示就会变成一句无信息的 `[object Object]`。
  it('json_rpc_errors_surface_as_errors', async () => {
    const client = wrap(() =>
      Promise.reject({ code: -32603, message: 'lua-language-server not found' }),
    );

    const err: unknown = await client.request('textDocument/hover', {}).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('textDocument/hover');
    expect((err as Error).message).toContain('lua-language-server not found');
    expect((err as Error).message).not.toContain('[object Object]');
  });

  /// 超时映射是既有行为，不得被上面的改造覆盖掉。
  it('timeout_mapping_is_preserved', async () => {
    const client = wrap(() => Promise.reject(new Error('Request timed out')));

    const err: unknown = await client
      .request('textDocument/definition', {})
      .catch((e: unknown) => e);

    expect((err as Error).message).toBe('LSP request timed out (Go to Definition)');
  });

  /// 已经是 Error 的错误原样放行（不叠第二层文案）。
  it('existing_errors_pass_through_unchanged', async () => {
    const original = new Error('server crashed');
    const client = wrap(() => Promise.reject(original));

    const err: unknown = await client.request('textDocument/hover', {}).catch((e: unknown) => e);

    expect(err).toBe(original);
  });
});

describe('acquireLspPlugin — initialize 失败必须被观察且死 client 不得复用', () => {
  /**
   * 走到「下一拍」：Node 在微任务队列排空后的**宏任务边界**派发 `unhandledRejection`，
   * 微任务冲刷不到它。`setImmediate` 是确定性的下一拍（不依赖任何时长，不是 sleep）。
   */
  const flushMacrotasks = async (): Promise<void> => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  beforeEach(() => {
    MockLSPClient.instances.length = 0;
    MockLSPClient.connectBehavior = 'ok';
    MockTransport.instances.length = 0;
  });

  afterEach(() => {
    MockLSPClient.connectBehavior = 'ok';
  });

  /// `client.initializing` 是 connect 的 rejection 接收口（index.d.ts:299）：
  /// 无人 catch 就是 unhandled rejection ⇒ 全局 handler 弹 `[Frontend Error]` toast。
  /// 失败只落日志（用户可见面是 chip），不得再产生第二条信号。
  it('initialize_failure_is_observed', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    MockLSPClient.connectBehavior = 'fail';

    acquire('/init-fail', 'lua', 'file:///init-fail/a.lua');
    await flushMacrotasks();

    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('lua');

    errorSpy.mockRestore();
  });

  /// 死 client 不得留在池里：`initializing` 已 rejected ⇒ 后续 `request()` 恒失败，
  /// 直到池条目 idle 销毁前该 (project, language) 永远不可用（用户点 Retry 也救不回）。
  it('initialize_failure_invalidates_the_pool_entry', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    MockLSPClient.connectBehavior = 'fail';

    const stale = acquire('/init-fail-2', 'lua', 'file:///init-fail-2/a.lua');
    await flushMacrotasks();

    expect(MockLSPClient.instances).toHaveLength(1);
    // 失效 = 立即销毁（transport.destroy）并删条目，不等 15s 宽限
    expect(MockTransport.instances[0]?.destroy).toHaveBeenCalledTimes(1);

    // 下一次打开文件 ⇒ 新 client + 新 transport
    const fresh = acquire('/init-fail-2', 'lua', 'file:///init-fail-2/b.lua');
    expect(MockLSPClient.instances).toHaveLength(2);
    expect(MockTransport.instances).toHaveLength(2);

    // 旧句柄的归还不得碰到新条目（身份绑定，不是按 key 归还）
    stale.release();
    expect(MockTransport.instances[1]?.destroy).not.toHaveBeenCalled();

    fresh.release();
    errorSpy.mockRestore();
  });

  /// 成功路径不得被误失效：`initializing` resolve 后池条目继续复用（不新建 client）。
  it('successful_initialize_keeps_the_pool_entry', async () => {
    acquire('/init-ok', 'lua', 'file:///init-ok/a.lua');
    await flushMacrotasks();
    acquire('/init-ok', 'lua', 'file:///init-ok/b.lua');

    expect(MockLSPClient.instances).toHaveLength(1);
    expect(MockTransport.instances).toHaveLength(1);
  });
});

describe('makeWorkspaceTolerantToRemount — 同 uri 重挂竞态容忍', () => {
  function makeFakeWorkspace() {
    return {
      getFile: vi.fn(),
      closeFile: vi.fn(),
      openFile: vi.fn(),
    };
  }

  it('同 uri 旧条目仍在 → 先摘旧（closeFile）再登记（openFile）', () => {
    const fake = makeFakeWorkspace();
    // 模拟 HMR 竞态：旧视图条目仍被 workspace 持有
    fake.getFile.mockReturnValueOnce({ uri: 'file:///p/main.go' });
    const originalOpenFile = fake.openFile; // 补丁会用包装器替换属性，先捕获原 spy
    makeWorkspaceTolerantToRemount(fake);

    fake.openFile('file:///p/main.go', 'go', {} as never);

    expect(fake.closeFile).toHaveBeenCalledWith('file:///p/main.go', {});
    expect(originalOpenFile).toHaveBeenCalledWith('file:///p/main.go', 'go', {});
  });

  it('全新 uri → 直接登记（无多余 didClose）', () => {
    const fake = makeFakeWorkspace();
    fake.getFile.mockReturnValue(null);
    const originalOpenFile = fake.openFile;
    makeWorkspaceTolerantToRemount(fake);

    fake.openFile('file:///p/other.go', 'go', {} as never);

    expect(fake.closeFile).not.toHaveBeenCalled();
    expect(originalOpenFile).toHaveBeenCalledWith('file:///p/other.go', 'go', {});
  });
});

describe('诊断渲染链 — 推送诊断在编辑器装配下渲染波浪线', () => {
  it('setDiagnostics 产生 cm-lintRange-error 装饰（自组装：无 linter 挂载亦渲染）', () => {
    // 验证渲染链自组装：编辑器装配（无 linter）下，首次 setDiagnostics 经
    // maybeEnableLint 自动追加 lint 渲染扩展（lintState.provide 提供 wavy
    // decorations + hover tooltip）。**真实场景中波浪线缺失 = 诊断未到达视图**
    // （LS 会话未运行 / uri-version 不匹配被 serverDiagnostics 丢弃），
    // 而非渲染器缺失——归因见任务 design.md 勘误。
    // 注意：零长度文档下 0..3 诊断走 widget 路径而非 mark 波浪线，故 doc 必须有内容。
    acquire('/pl', 'go', 'file:///pl/main.go');
    const parent = document.createElement('div');
    // 装配数组里混有两类东西：CM 扩展 + `LSPClientExtension` 对象（如诊断护栏）。
    // 真实 `LSPClient` 会按 `notificationHandlers`/`clientCapabilities` 拆分，mock 不会
    // —— 这里模拟同样的拆分，只把 CM 扩展交给 EditorState。
    const cmExtensions = (MockLSPClient.lastExtensions as unknown[]).filter(
      (ext) => !(ext && typeof ext === 'object' && 'notificationHandlers' in ext),
    );
    const view = new EditorView({
      state: EditorState.create({
        doc: 'const value = fmt.Println(1);',
        extensions: cmExtensions as never,
      }),
      parent,
    });

    view.dispatch(
      setDiagnostics(view.state, [
        { from: 0, to: 3, severity: 'error', message: 'undefined: fmt' },
      ]),
    );

    expect(view.dom.querySelector('.cm-lintRange-error')).not.toBeNull();
    view.destroy();
  });
});
