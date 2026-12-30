// @vitest-environment node
/**
 * 单行查询编排的判据（角色方向这条曾经写反过一次，必须逐条钉死）。
 */
import { describe, expect, it, vi } from 'vitest';

import type { HierarchyResult } from '@/features/lsp';

import { planLineQuery, queryDeclaration } from '../hierarchyQuery';

function result(role: HierarchyResult['role'], count = 1): HierarchyResult {
  return {
    role,
    targets: Array.from({ length: count }, (_, i) => ({
      uri: `file:///a#${i}`,
      line: i,
      character: 0,
      preview: '',
    })),
    truncated: false,
  };
}

const empty = (role: HierarchyResult['role']) => result(role, 0);
const decl = (kind: number) => ({ line: 3, character: 7, kind });

describe('planLineQuery — 角色判据', () => {
  it('Interface 是天然接口侧：只问正向（即使能反向）', () => {
    expect(planLineQuery(11, true)).toBe('forward-only');
  });

  it('其余种类：能反向就先反向（gopls 的 implementation 是双向的）', () => {
    for (const kind of [5, 6, 12, 23]) {
      expect(planLineQuery(kind, true)).toBe('reverse-first');
    }
  });

  it('没有反向通道时一律只问正向', () => {
    expect(planLineQuery(6, false)).toBe('forward-only');
  });
});

describe('queryDeclaration — 编排顺序', () => {
  it('实现侧：反向命中即返回，不再发正向（省一次往返）', async () => {
    const fetch = vi.fn(async (direction: string) =>
      direction === 'reverse' ? result('implementation') : empty('interface'),
    );
    await expect(queryDeclaration(fetch, 'file:///a', decl(6), true)).resolves.toMatchObject({
      role: 'implementation',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('reverse', 'file:///a', 3, 7);
  });

  it('反向为空 → 落回正向', async () => {
    const fetch = vi.fn(async (direction: string) =>
      direction === 'reverse' ? empty('implementation') : result('interface'),
    );
    await expect(queryDeclaration(fetch, 'file:///a', decl(6), true)).resolves.toMatchObject({
      role: 'interface',
    });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(['reverse', 'forward']);
  });

  it('接口种类：先正向；为空且能反向时补一次反向', async () => {
    const fetch = vi.fn(async (direction: string) =>
      direction === 'forward' ? empty('interface') : result('implementation'),
    );
    await expect(queryDeclaration(fetch, 'file:///a', decl(11), true)).resolves.toMatchObject({
      role: 'implementation',
    });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(['forward', 'reverse']);
  });

  it('都没有命中 → null（无图标，不是错误）', async () => {
    const fetch = vi.fn(async () => empty('interface'));
    await expect(queryDeclaration(fetch, 'file:///a', decl(11), false)).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
