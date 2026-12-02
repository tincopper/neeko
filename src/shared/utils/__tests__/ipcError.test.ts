// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { tagIpcError } from '../ipcError';

/**
 * IPC 失败归属的**机制**用例（策略不在这里：哪些前缀只落日志归
 * `errorReporting.LOG_ONLY_ERROR_PREFIXES`）。
 *
 * 判据：错误必须能回答「哪条命令 + 为什么」—— 且原因绝不退回 `[object Object]`。
 */
describe('tagIpcError', () => {
  const PREFIX = '[demo-ipc]';

  it('字符串原因原样带上，并给出命令名', () => {
    const err = tagIpcError(PREFIX, 'demo_request', 'LSP error: spawn failed');

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('[demo-ipc] demo_request: LSP error: spawn failed');
  });

  /// JSON-RPC / 第三方 reject 的常见形态是**普通对象**：`String()` 会给 `[object Object]`。
  it('对象原因取 message 字段（不产出 [object Object]）', () => {
    const err = tagIpcError(PREFIX, 'demo_transport', {
      code: -32603,
      message: 'no language server for lua',
    });

    expect(err.message).toBe('[demo-ipc] demo_transport: no language server for lua');
    expect(err.message).not.toContain('[object Object]');
  });

  it('无 message 的对象退化为有界 JSON；循环引用也不抛', () => {
    expect(tagIpcError(PREFIX, 'c1', { code: -32603 }).message).toBe(
      '[demo-ipc] c1: {"code":-32603}',
    );

    const circular: Record<string, unknown> = { code: 1 };
    circular.self = circular;
    expect(() => tagIpcError(PREFIX, 'c2', circular)).not.toThrow();
  });
});
