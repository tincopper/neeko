// @vitest-environment node
// eslint-disable-next-line no-restricted-imports -- 测试需直接断言 invoke 被调用（setup 已全局 mock）
import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lspGoToImplementation, lspServerCapabilities } from '../lspApi';

const mockedInvoke = vi.mocked(invoke);

/**
 * 接口 ↔ 实现导航的 IPC 契约（12-04 P0）。
 *
 * 两条命令各自有**存在理由**，都不是「顺手加个包装」：
 * - `lsp_go_to_implementation` 必须独立于通用 `lsp_request`：只有它记 preauth 账，
 *   项目外实现目标才读得到（红线 8）；
 * - `lsp_server_capabilities` 只回布尔投影：原始 `capabilities` 是未归一的
 *   `boolean | {…}` 联合，UI 层消费必踩。
 *
 * 这里钉的是**命令名与参数名**——参数名写错时 Tauri 端反序列化失败，症状是运行时
 * 「命令不存在 / 参数缺失」，编译期完全静默。
 */
describe('lspApi 接口↔实现导航', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lspGoToImplementation 走专用命令，参数名与 Rust 签名一致', async () => {
    mockedInvoke.mockResolvedValueOnce({ lspResult: [], fileContent: null });

    await lspGoToImplementation('/p', 'go', 'file:///p/a.go', 3, 7);

    expect(mockedInvoke).toHaveBeenCalledWith('lsp_go_to_implementation', {
      projectPath: '/p',
      languageId: 'go',
      uri: 'file:///p/a.go',
      line: 3,
      character: 7,
    });
    // 不得退化成通用请求通道（不记账 ⇒ 项目外目标静默失败）。
    expect(mockedInvoke).not.toHaveBeenCalledWith('lsp_request', expect.anything());
  });

  it('lspGoToImplementation 原样返回后端载荷（lspResult + 预读 fileContent）', async () => {
    const payload = {
      lspResult: [{ uri: 'file:///p/impl.go', range: { start: {}, end: {} } }],
      fileContent: 'func (e English) greet() {}\n',
    };
    mockedInvoke.mockResolvedValueOnce(payload);

    await expect(lspGoToImplementation('/p', 'go', 'file:///p/a.go', 0, 0)).resolves.toEqual(
      payload,
    );
  });

  it('lspServerCapabilities 读只读能力出口，不回原始 capabilities', async () => {
    mockedInvoke.mockResolvedValueOnce({ implementation: true, typeHierarchy: false });

    await expect(lspServerCapabilities('/p', 'rust')).resolves.toEqual({
      implementation: true,
      typeHierarchy: false,
    });
    expect(mockedInvoke).toHaveBeenCalledWith('lsp_server_capabilities', {
      projectPath: '/p',
      languageId: 'rust',
    });
  });

  it('无会话时能力出口是全 false（不是错误）', async () => {
    mockedInvoke.mockResolvedValueOnce({ implementation: false, typeHierarchy: false });

    await expect(lspServerCapabilities('/p', 'lua')).resolves.toEqual({
      implementation: false,
      typeHierarchy: false,
    });
  });
});
