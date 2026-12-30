// @vitest-environment node
/**
 * Linear 凭据通道的前端唯一入口。
 *
 * `invoke` 由 `src/testing/setup.ts` 全局 mock（`@/testing/tauriCore`），与
 * `shared/api/__tests__/fileBytes.test.ts` 同一手法 —— 不自己 mock
 * `@tauri-apps/api/core`（那条路径被 ESLint 限制：业务代码只能经 api wrapper 调它）。
 *
 * 这里钉住的是**命令名与参数形状**：它们是跨栈契约，写错时 TS 不报错、运行时静默拿到
 * undefined。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  linearConnect,
  linearDisconnect,
  linearListWorkItems,
  linearStatus,
} from '@/shared/api/integrationsApi';
import { invoke } from '@/testing/tauriCore';

const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ kind: 'notConfigured', message: 'n/a' });
});

describe('integrationsApi', () => {
  it('linear_status 不带参数', async () => {
    await linearStatus();
    expect(invokeMock).toHaveBeenCalledWith('linear_status');
  });

  it('linear_connect 用 camelCase 的 apiKey 传参', async () => {
    await linearConnect('lin_api_x');
    // Tauri 把参数名从 camelCase 映射到 Rust 的 snake_case；写成 api_key 会得到
    // 「missing required key apiKey」的运行时错误，而 TS 完全看不出来。
    expect(invokeMock).toHaveBeenCalledWith('linear_connect', { apiKey: 'lin_api_x' });
  });

  it('linear_disconnect 不带参数（幂等删除）', async () => {
    await linearDisconnect();
    expect(invokeMock).toHaveBeenCalledWith('linear_disconnect');
  });

  it('linear_list_work_items 透传 limit（undefined 交给后端取默认值）', async () => {
    await linearListWorkItems();
    expect(invokeMock).toHaveBeenCalledWith('linear_list_work_items', { limit: undefined });

    await linearListWorkItems(10);
    expect(invokeMock).toHaveBeenLastCalledWith('linear_list_work_items', { limit: 10 });
  });
});
