// @vitest-environment node
/**
 * Provider 状态归一化的行为契约。
 *
 * 钉住三类真实输入：正常四档、命令未注册（`undefined`）、未知 `kind`。第二类是本模块
 * 存在的理由 —— 旧版后端 / 未 mock 的测试环境下 `invoke` 会给出 `undefined`，页面必须
 * 渲染「不可用 + 原因」，而不是在 `undefined.kind` 上抛错把整页打白。
 */
import { describe, expect, it } from 'vitest';

import { providerStatusOf } from '../providerStatus';

describe('providerStatusOf', () => {
  it('connected 带展示名时进入 ready', () => {
    expect(providerStatusOf({ kind: 'connected', accountLabel: 'Tin' })).toEqual({
      status: 'ready',
      detail: 'Tin',
    });
  });

  it('connected 缺展示名仍是 ready（连接成功不等于展示名可用）', () => {
    expect(providerStatusOf({ kind: 'connected' })).toEqual({ status: 'ready', detail: null });
  });

  it.each(['notConfigured', 'invalid', 'error'] as const)('%s 带着原因进入 blocked', (kind) => {
    expect(providerStatusOf({ kind, message: 'why' })).toEqual({
      status: 'blocked',
      reason: 'why',
    });
  });

  it('命令未注册（undefined / null）不抛错，给出兜底原因', () => {
    for (const input of [undefined, null]) {
      expect(providerStatusOf(input)).toEqual({
        status: 'blocked',
        reason: 'Provider status is unavailable',
      });
    }
  });

  it('未知 kind 与缺失 message 都落到兜底原因', () => {
    expect(providerStatusOf({ kind: 'somethingElse' })).toEqual({
      status: 'blocked',
      reason: 'Provider status is unavailable',
    });
    expect(providerStatusOf({ kind: 'error' })).toEqual({
      status: 'blocked',
      reason: 'Provider status is unavailable',
    });
  });
});
