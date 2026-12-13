// @vitest-environment node
// Mock the CM6 packages before importing the unit under test.
vi.mock('@codemirror/lsp-client', () => {
  // A mock LSPClient that records the extensions it was constructed with and
  // returns a predictable plugin extension. This lets us assert that the
  // signatureHelp extension is actually wired in by `acquireLspPlugin`.
  class MockLSPClient {
    lastExtensions: unknown[] = [];
    lastTimeout = 0;
    // workspace 存根：acquireLspPlugin 会对 openFile 打重挂容忍补丁（缺 stub 会崩）。
    workspace = {
      getFile: () => null,
      closeFile: () => {},
      openFile: () => {},
    };
    // 真实 `LSPClient` 的公开字段（index.d.ts）：acquireLspPlugin 必须能挂 handler。
    initializing: Promise<null> = Promise.resolve(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(cfg: any) {
      this.lastExtensions = cfg.extensions ?? [];
      this.lastTimeout = cfg.timeout ?? 0;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    plugin(): any {
      return { mocked: 'pluginExtension' };
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    connect() {}
  }
  return {
    LSPClient: MockLSPClient,
    serverDiagnostics: vi.fn().mockReturnValue({ mocked: 'serverDiagnostics' }),
    // signatureHelp() returns an extension array — mimic that shape.
    signatureHelp: vi.fn().mockReturnValue({ mocked: 'signatureHelpExtension' }),
    serverCompletionSource: vi.fn().mockResolvedValue(null),
    LSPPlugin: { get: vi.fn() },
    createLspHoverTooltips: vi.fn().mockReturnValue({ mocked: 'hoverTooltips' }),
  };
});
vi.mock('@codemirror/state', () => ({ type: {} }));
vi.mock('@codemirror/view', () => ({
  // 组字 gate 经 `ViewPlugin.define` 装配（本文件只被测入口的惰性依赖）。
  ViewPlugin: { define: () => ({}), fromClass: () => ({}) },
  EditorView: {
    theme: (spec: unknown) => ({ type: 'theme', spec }),
    baseTheme: (spec: unknown) => ({ type: 'baseTheme', spec }),
    updateListener: { of: () => ({}) },
  },
  tooltips: (config: unknown) => ({ type: 'tooltips', config }),
  type: {},
}));
vi.mock('@codemirror/autocomplete', () => ({
  autocompletion: () => ({}),
}));
// Mock the local hover extension so acquireLspPlugin doesn't pull in the
// real CM6 hover plumbing (which needs a live EditorView).
vi.mock('../lspHoverExtension', () => ({
  createLspHoverTooltips: vi.fn().mockReturnValue({ mocked: 'hoverTooltips' }),
}));

// Import after mocks are set up.

import { signatureHelp } from '@codemirror/lsp-client';

import { acquireLspPlugin, __resetLspClientPoolForTests } from '../lspClientManager';

describe('lspClientManager.signatureHelp wiring', () => {
  beforeEach(() => {
    __resetLspClientPoolForTests();
    vi.restoreAllMocks();
  });

  it('should_include_signatureHelp_extension_in_LSPClient_config', () => {
    // Spy on the signatureHelp factory to detect when it is invoked by the
    // manager while constructing the LSP client.
    const sigHelpSpy = vi.mocked(signatureHelp);

    acquireLspPlugin('/proj', 'rust', 'file:///proj/lib.rs');

    // The factory must have been called (with no args) to opt-in the default
    // keymap + plugin behavior.
    expect(sigHelpSpy).toHaveBeenCalled();
    expect(sigHelpSpy.mock.calls.some((call) => call.length === 0)).toBe(true);
  });

  it('should_return_a_callable_plugin_after_acquire', () => {
    // The public contract: acquireLspPlugin returns a handle whose `extension`
    // is the CM6 plugin produced by MockLSPClient.plugin().
    const first = acquireLspPlugin('/proj2', 'typescript', 'file:///proj2/app.tsx');
    const firstExtension = first.extension as any[];
    expect(firstExtension[0].mocked).toBe('pluginExtension');
    // 第二项是**按视图**的组字 settle 同步订阅（每视图一份，不复用 client 级单例）。
    expect(firstExtension[1]).toBeTruthy();

    // Re-acquire the same key — cache hit on the bundle (MockLSPClient 不重建)，
    // 但视图扩展仍然是本次 acquire 新组装的（共享 client 不持有宿主闭包）。
    const second = acquireLspPlugin('/proj2', 'typescript', 'file:///proj2/app.tsx');
    const secondExtension = second.extension as any[];
    expect(secondExtension[0].mocked).toBe('pluginExtension');
    expect(secondExtension[1]).toBeTruthy();
  });

  it('should_release_without_throwing', () => {
    // 句柄的 `release` 必须可重复调用且不抛（幂等由池保证）。
    const handle = acquireLspPlugin('/proj3', 'python', 'file:///proj3/main.py');
    expect(() => handle.release()).not.toThrow();
    expect(() => handle.release()).not.toThrow();
  });

  it('should_reset_pool_cleanly', () => {
    acquireLspPlugin('/proj4', 'go', 'file:///proj4/main.go');
    expect(() => __resetLspClientPoolForTests()).not.toThrow();
    // After reset, acquiring again must succeed (no stale state).
    expect(() => acquireLspPlugin('/proj4', 'go', 'file:///proj4/main.go')).not.toThrow();
  });
});

describe('signatureHelp factory contract', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('should_be_callable_with_no_args', () => {
    expect(() => signatureHelp()).not.toThrow();
    expect(signatureHelp()).toBeTruthy();
  });

  it('should_accept_keymap_false_option', () => {
    expect(() => signatureHelp({ keymap: false })).not.toThrow();
  });
});
