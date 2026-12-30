// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { githubProviderPreference, PROVIDER_STORAGE_KEY } from '../workItemsProviderPreference';

/**
 * 本文件只钉**本域专有的事实**：key 与默认值。
 *
 * 解析 / 容错 / 写入的通用行为由 `booleanPreference.test.ts` 统一覆盖 ——
 * 这里重复一遍只是在测同一个工厂。历史事故（Settings 自己声明另一个 key）正是
 * 「key 只有一份」这条契约被破坏的形态，所以它值得单独钉住。
 */
describe('githubProviderPreference', () => {
  it('key 是 Settings 与 Tasks 共用的那一个（改动会让两边静默分叉）', () => {
    expect(githubProviderPreference.storageKey).toBe(PROVIDER_STORAGE_KEY);
    expect(PROVIDER_STORAGE_KEY).toBe('neeko.work-items.githubProvider');
  });

  it('默认关闭（联期不许替用户打开外部依赖）', () => {
    expect(githubProviderPreference.read(null)).toBe(false);
    expect(githubProviderPreference.read({ getItem: () => null, setItem: () => {} })).toBe(false);
  });
});
