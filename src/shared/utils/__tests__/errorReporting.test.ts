// eslint-disable-next-line no-restricted-imports -- 测试需直接断言 invoke 被调用（setup 已全局 mock）
import { invoke } from '@tauri-apps/api/core';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

import {
  isBenignWarning,
  normalizeErrorMessage,
  reportFrontendError,
  resetFrontendErrorThrottle,
  setErrorNotifier,
} from '@/shared/utils/errorReporting';

const mockedInvoke = vi.mocked(invoke);
const mockNotify = vi.fn();

describe('reportFrontendError', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedInvoke.mockResolvedValue(undefined);
    resetFrontendErrorThrottle();
    // 注入 mock notifier，避免依赖真实 notificationStore
    setErrorNotifier(mockNotify);
  });

  afterEach(() => {
    resetFrontendErrorThrottle();
    setErrorNotifier(null);
    vi.restoreAllMocks();
  });

  it('Error 对象上报 message 与 stack', () => {
    const err = new Error('boom');
    err.stack = 'at line 1';

    reportFrontendError('test.source', err);

    expect(mockedInvoke).toHaveBeenCalledWith(
      'log_frontend_error',
      expect.objectContaining({ source: 'test.source', message: 'boom', stack: 'at line 1' }),
    );
    expect(mockNotify).toHaveBeenCalledWith('boom');
  });

  it('字符串错误原样作为 message', () => {
    reportFrontendError('test.source', 'raw message');

    expect(mockedInvoke).toHaveBeenCalledWith(
      'log_frontend_error',
      expect.objectContaining({ message: 'raw message' }),
    );
  });

  it('非 Error 值转为字符串 message', () => {
    reportFrontendError('test.source', 42);

    expect(mockedInvoke).toHaveBeenCalledWith(
      'log_frontend_error',
      expect.objectContaining({ message: '42' }),
    );
  });

  /// 2026-12-02 真机：JSON-RPC 错误（普通对象）经 `String()` 变成 `[object Object]`，
  /// 用户完全看不到原因。对象带 `message` 时必须取它（那是真实原因）。
  it('对象 reject 取 message（JSON-RPC 错误不再 [object Object]）', () => {
    reportFrontendError('test.source', {
      code: -32603,
      message: 'LSP error: lua-language-server not found',
    });

    expect(mockedInvoke).toHaveBeenCalledWith(
      'log_frontend_error',
      expect.objectContaining({ message: 'LSP error: lua-language-server not found' }),
    );
    expect(mockNotify).toHaveBeenCalledWith('LSP error: lua-language-server not found');
  });

  it('无 message 的对象退化为有界 JSON（至少能看到形状）', () => {
    reportFrontendError('test.source', { code: -32603 });

    expect(mockedInvoke).toHaveBeenCalledWith(
      'log_frontend_error',
      expect.objectContaining({ message: '{"code":-32603}' }),
    );
  });

  /// 用户直接诉求（2026-12-02）：「这种错误就不要报了，都看不到是什么内容」。
  /// 归一化后仍无内容的（`[object Object]` / `{}`）**只落日志**——提示本身不能带行动信息时，
  /// 弹出来只会训练用户忽略所有提示。
  it('无内容的错误只落日志、不弹 toast', () => {
    reportFrontendError('test.source', {});
    expect(mockedInvoke).toHaveBeenCalledTimes(1);
    expect(mockNotify).not.toHaveBeenCalled();

    resetFrontendErrorThrottle();
    reportFrontendError('test.source', '[object Object]');
    expect(mockedInvoke).toHaveBeenCalledTimes(2);
    expect(mockNotify).not.toHaveBeenCalled();
  });

  /// 域级豁免（I3）：LSP 失败的用户可见面是状态栏 chip + View Logs；全局 toast 再报一次
  /// 就是同一条失败的两个提示（2026-12-02 真机：两条通知内容逐字相同）。
  it('LSP IPC 失败只落日志（该域有 chip 作为用户面）', () => {
    reportFrontendError(
      'unhandledrejection',
      new Error('[lsp-ipc] lsp_request: LSP error: Failed to run lua-language-server'),
    );

    expect(mockedInvoke).toHaveBeenCalledWith(
      'log_frontend_error',
      expect.objectContaining({
        message: '[lsp-ipc] lsp_request: LSP error: Failed to run lua-language-server',
      }),
    );
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it('同 source 5s 内节流只上报一次', () => {
    reportFrontendError('test.source', 'a');
    reportFrontendError('test.source', 'b');

    expect(mockedInvoke).toHaveBeenCalledTimes(1);
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it('toast message 截断到 200 字符', () => {
    reportFrontendError('test.source', 'x'.repeat(500));

    expect(mockNotify).toHaveBeenCalledWith('x'.repeat(200));
  });

  it('未注册 notifier 时不抛错', () => {
    setErrorNotifier(null);

    expect(() => reportFrontendError('test.source', 'boom')).not.toThrow();
    expect(mockedInvoke).toHaveBeenCalledTimes(1);
  });

  it('invoke 异步失败静默（不抛出）', () => {
    mockedInvoke.mockRejectedValue(new Error('network'));

    expect(() => reportFrontendError('test.source', 'boom')).not.toThrow();
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it('invoke 同步抛错也静默（async 防御包装回归）', () => {
    mockedInvoke.mockImplementation(() => {
      throw new Error('sync crash');
    });

    expect(() => reportFrontendError('test.source', 'boom')).not.toThrow();
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it('notifier 同步抛错也静默（不抛出）', () => {
    setErrorNotifier(() => {
      throw new Error('toast crash');
    });

    expect(() => reportFrontendError('test.source', 'boom')).not.toThrow();
    expect(mockedInvoke).toHaveBeenCalledTimes(1);
  });
});

describe('isBenignWarning', () => {
  it('识别 ResizeObserver loop 前缀为良性警告', () => {
    expect(isBenignWarning('ResizeObserver loop completed with undelivered notifications.')).toBe(
      true,
    );
  });

  it('普通错误非良性警告', () => {
    expect(isBenignWarning('render boom')).toBe(false);
  });

  it('识别 CodeMirror scanTile 内部崩溃为良性（外部库已知边界 bug，自愈）', () => {
    // posAtCoords → scanTile：hover 定时检查触发，tile.children[scan.i] 越界，
    // 该次 hover 检查自愈、无功能损害——落日志、不打扰用户
    expect(isBenignWarning("undefined is not an object (evaluating 'child.isText')")).toBe(true);
  });

  it('同族 posAtCoords 崩溃（d.top 形态）非良性（属于应上报的真实回归）', () => {
    expect(isBenignWarning("undefined is not an object (evaluating 'd.top')")).toBe(false);
  });
});

describe('reportFrontendError 良性警告豁免', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedInvoke.mockResolvedValue(undefined);
    resetFrontendErrorThrottle();
    setErrorNotifier(mockNotify);
  });

  afterEach(() => {
    resetFrontendErrorThrottle();
    setErrorNotifier(null);
    vi.restoreAllMocks();
  });

  it('良性警告仍落日志但不弹 toast', () => {
    reportFrontendError(
      'window.error',
      'ResizeObserver loop completed with undelivered notifications.',
    );

    expect(mockedInvoke).toHaveBeenCalledTimes(1);
    expect(mockNotify).not.toHaveBeenCalled();
  });
});

describe('normalizeErrorMessage', () => {
  it('裸 "Request timed out" 改写为带来源的英文提示', () => {
    expect(normalizeErrorMessage('Request timed out')).toBe(
      'LSP request timed out (language server did not respond in time)',
    );
  });

  it('其他消息原样保留', () => {
    expect(normalizeErrorMessage('boom')).toBe('boom');
    expect(normalizeErrorMessage('')).toBe('');
  });
});
