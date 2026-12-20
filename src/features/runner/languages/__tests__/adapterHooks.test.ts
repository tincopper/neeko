// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { javaConsoleInvariant } from '../java/runtime';
import { adapterHookFor } from '../registry';

/**
 * 会话生命周期钩子的 characterization 测试（方案 B 阶段 4）。
 *
 * 这些判定原先硬编码在通用 `debugStore` 里（`config.type === 'go' | 'java'` 三语言文案分支 +
 * 后端标签零命中终止），**当时无任何测试覆盖**。迁到语言模块前先钉住
 * 行为，避免搬迁时静默改变：
 * 1. DAP `type` → 语言模块按表解析（未登记 type → `null`，调用方走通用兜底）；
 * 2. 「0 用例」不变式对 JDTLS 会话成立、且同一会话只报一次。
 */
describe('adapterHookFor — DAP type → 语言模块', () => {
  it('java / go 直连；lldb 与 codelldb 都归 Rust', () => {
    expect(adapterHookFor('java')?.id).toBe('java');
    expect(adapterHookFor('go')?.id).toBe('go');
    expect(adapterHookFor('lldb')?.id).toBe('rust');
    expect(adapterHookFor('codelldb')?.id).toBe('rust');
  });

  it('未登记的 type → null（调用方走通用兜底，不误报语言指引）', () => {
    expect(adapterHookFor('custom-adapter')).toBeNull();
    expect(adapterHookFor('')).toBeNull();
  });
});

describe('javaConsoleInvariant — Console Launcher「0 用例」不变式', () => {
  const zeroSummaryLine = 'Thanks for using JUnit! Support its maintenance by becoming a sponsor!';

  it('JDTLS 后端 + 已报过 → 不再重复（一次语义由闩锁保证）', () => {
    expect(javaConsoleInvariant('0 tests found', true)).toBeNull();
  });

  it('JDTLS 后端 + 非零命中汇总行 → null（普通输出不触发终止）', () => {
    expect(javaConsoleInvariant('2 tests found', false)).toBeNull();
    // 该行本身是 Console Launcher 的常规文案（不含「0 tests」汇总），不得误判。
    expect(javaConsoleInvariant(zeroSummaryLine, false)).toBeNull();
  });

  it('JDTLS 后端 + 命中汇总行 → 终止会话并给出可自助的原因', () => {
    const verdict = javaConsoleInvariant('[         0 tests found          ]', false);
    expect(verdict?.stop).toBe(true);
    expect(verdict?.message).toContain('No tests were discovered for the requested selector');
  });
});
