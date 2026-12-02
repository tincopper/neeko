// @vitest-environment node
// eslint-disable-next-line no-restricted-imports -- 测试需直接断言 invoke 被调用（setup 已全局 mock）
import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isLogOnlyError } from '@/shared/utils/errorReporting';

import { lspListSessions, lspRequest } from '../lspApi';

const mockedInvoke = vi.mocked(invoke);

/**
 * LSP IPC 失败的**归属与可见面**契约（2026-12-02 真机）：
 *
 * - 归属：裸字符串 rejection 无法看出是哪个命令失败 → 加 `[lsp-ipc] <command>` 前缀
 *   （未处理 rejection 的日志据此可定位）；
 * - 可见面：该域的用户面是状态栏 chip + View Logs，全局 toast 不再重复报。
 */
describe('lspApi 失败归属', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('失败被标注命令名，且落在 log-only 前缀下', async () => {
    mockedInvoke.mockRejectedValueOnce('LSP error: Failed to run lua-language-server');

    const err: unknown = await lspListSessions().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(
      '[lsp-ipc] lsp_list_sessions: LSP error: Failed to run lua-language-server',
    );
    expect(isLogOnlyError((err as Error).message)).toBe(true);
  });

  it('每个命令各自标注（lsp_request 不共享 lsp_list_sessions 的名）', async () => {
    mockedInvoke.mockRejectedValueOnce('LSP error: no plugin');

    const err: unknown = await lspRequest('/p', 'lua', 'textDocument/hover', {}).catch(
      (e: unknown) => e,
    );

    expect((err as Error).message).toBe('[lsp-ipc] lsp_request: LSP error: no plugin');
  });

  it('成功结果原样返回（不包一层）', async () => {
    mockedInvoke.mockResolvedValueOnce([]);

    await expect(lspListSessions()).resolves.toEqual([]);
  });
});
