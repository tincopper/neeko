// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import type { HierarchyResult, HierarchyTarget } from '@/features/lsp';

import { dispatchHierarchyResult } from '../hierarchyDispatch';

function target(uri: string, line = 0): HierarchyTarget {
  return { uri, line, character: 0, preview: '' };
}

function handlers() {
  return { jump: vi.fn(), openList: vi.fn() };
}

describe('dispatchHierarchyResult — 0 / 1 / N 三态分流', () => {
  it('0 个目标 → 静默（不弹空列表、不提示错误）', () => {
    const h = handlers();
    const result: HierarchyResult = { role: 'interface', targets: [], truncated: false };

    expect(dispatchHierarchyResult(result, 'greet', h)).toBe('silent');
    expect(h.jump).not.toHaveBeenCalled();
    expect(h.openList).not.toHaveBeenCalled();
  });

  it('1 个目标 → 直接跳转，并带上预读内容', () => {
    const h = handlers();
    const single = target('file:///impl.rs', 7);
    const result: HierarchyResult = {
      role: 'interface',
      targets: [single],
      truncated: false,
      preloadedContent: 'impl body',
    };

    expect(dispatchHierarchyResult(result, 'greet', h)).toBe('jump');
    expect(h.jump).toHaveBeenCalledWith(single, 'impl body');
    expect(h.openList).not.toHaveBeenCalled();
  });

  it('1 个目标且无预读 → preloadedContent 归一为 null', () => {
    const h = handlers();
    const result: HierarchyResult = {
      role: 'implementation',
      targets: [target('file:///trait.rs')],
      truncated: false,
    };

    dispatchHierarchyResult(result, undefined, h);
    expect(h.jump).toHaveBeenCalledWith(expect.anything(), null);
  });

  it('N 个目标 → 候选列表，符号名作为标题提示透传', () => {
    const h = handlers();
    const targets = [target('file:///a.rs', 1), target('file:///b.rs', 2)];
    const result: HierarchyResult = { role: 'interface', targets, truncated: false };

    expect(dispatchHierarchyResult(result, 'greet', h)).toBe('list');
    expect(h.openList).toHaveBeenCalledWith(targets, 'greet');
    expect(h.jump).not.toHaveBeenCalled();
  });

  it('截断的结果仍按 N 个处理（不额外提示，列表自身说明规模）', () => {
    const h = handlers();
    const result: HierarchyResult = {
      role: 'interface',
      targets: [target('file:///a.rs'), target('file:///b.rs')],
      truncated: true,
    };

    expect(dispatchHierarchyResult(result, undefined, h)).toBe('list');
    expect(h.openList).toHaveBeenCalledWith(result.targets, undefined);
  });
});
