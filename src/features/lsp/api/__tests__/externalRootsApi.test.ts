// @vitest-environment node
// eslint-disable-next-line no-restricted-imports -- 测试需直接断言 invoke 被调用（setup 已全局 mock）
import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getExternalRoots, lspGetExternalRoots } from '../lspApi';
import type { LspExternalRootSnapshotDto } from '../lspApiTypes';

const mockedInvoke = vi.mocked(invoke);

/**
 * 外部根快照 IPC 契约（子任务 1）。
 *
 * 钉命令名与参数名（Tauri 端按 camelCase 反序列化，写错时编译期静默、运行时
 * 「参数缺失」），并钉住 force 的默认值语义（缺省走缓存，true 才重探）。
 */
describe('lspApi 外部根快照', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const snapshot: LspExternalRootSnapshotDto = {
    projectPath: '/p',
    languageId: 'go',
    roots: [
      {
        kind: 'sdkStdlib',
        label: 'GOROOT',
        path: '/usr/local/go/src',
        languageId: 'go',
        available: true,
      },
      {
        kind: 'sdkStdlib',
        label: 'rust stdlib',
        path: '/rust/library',
        languageId: 'rust',
        available: false,
        hint: 'rustup component add rust-src',
      },
    ],
    entries: [
      {
        kind: 'dependencyCache',
        label: 'testify@v1.9.0',
        path: '/cache/github.com/stretchr/testify@v1.9.0',
        languageId: 'go',
        available: true,
      },
    ],
  };

  it('lspGetExternalRoots 走 lsp_external_roots 命令，参数名与 Rust 签名一致', async () => {
    mockedInvoke.mockResolvedValueOnce(snapshot);

    await lspGetExternalRoots('/p', 'go');

    expect(mockedInvoke).toHaveBeenCalledWith('lsp_external_roots', {
      projectPath: '/p',
      languageId: 'go',
      force: false,
    });
  });

  it('force=true 原样透传（重探刷新语义由后端执行）', async () => {
    mockedInvoke.mockResolvedValueOnce(snapshot);

    await lspGetExternalRoots('/p', 'rust', true);

    expect(mockedInvoke).toHaveBeenCalledWith('lsp_external_roots', {
      projectPath: '/p',
      languageId: 'rust',
      force: true,
    });
  });

  it('原样返回后端快照载荷（roots 含不可用根与 hint，entries 为依赖条目）', async () => {
    mockedInvoke.mockResolvedValueOnce(snapshot);

    await expect(lspGetExternalRoots('/p', 'go')).resolves.toEqual(snapshot);
  });

  it('getExternalRoots 是 lspGetExternalRoots 的别名（同一实现）', () => {
    expect(getExternalRoots).toBe(lspGetExternalRoots);
  });
});
