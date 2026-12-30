// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import type { LspLocation } from '../../types';
import {
  MAX_HIERARCHY_TARGETS,
  PREVIEW_MAX_CHARS,
  buildHierarchyResult,
  dedupeTargets,
  emptyHierarchyResult,
  filterSelfTargets,
  limitTargets,
  normalizePreview,
  roleOf,
  toTargets,
} from '../relations';

function loc(uri: string, line: number, character = 0): LspLocation {
  return {
    uri,
    range: {
      start: { line, character },
      end: { line, character: character + 4 },
    },
  };
}

const ORIGIN = { uri: 'file:///repo/src/lib.rs', line: 3, character: 2 };

describe('roleOf — 角色由查询方向决定', () => {
  it('正向（接口 → 实现）时当前符号是接口侧', () => {
    expect(roleOf('forward')).toBe('interface');
  });

  it('反向（实现 → 接口）时当前符号是实现侧', () => {
    expect(roleOf('reverse')).toBe('implementation');
  });
});

describe('filterSelfTargets — rust-analyzer 反向返回自身的陷阱', () => {
  it('丢弃与请求位置完全相同的结果', () => {
    const targets = [{ ...ORIGIN, preview: '' }];
    expect(filterSelfTargets(targets, ORIGIN)).toEqual([]);
  });

  it('同文件但不同行列的结果保留', () => {
    const targets = [
      { ...ORIGIN, line: ORIGIN.line + 1, preview: '' },
      { ...ORIGIN, character: ORIGIN.character + 1, preview: '' },
      { uri: 'file:///other.rs', line: ORIGIN.line, character: ORIGIN.character, preview: '' },
    ];
    expect(filterSelfTargets(targets, ORIGIN)).toHaveLength(3);
  });

  it('非自身结果原样保留（顺序不变）', () => {
    const targets = [
      { uri: 'file:///b.rs', line: 1, character: 0, preview: 'b' },
      { uri: 'file:///a.rs', line: 2, character: 0, preview: 'a' },
    ];
    expect(filterSelfTargets(targets, ORIGIN)).toEqual(targets);
  });
});

describe('dedupeTargets — uri + line + character 去重', () => {
  it('保留首次出现并保持原顺序', () => {
    const targets = [
      { uri: 'file:///b.rs', line: 1, character: 0 },
      { uri: 'file:///a.rs', line: 2, character: 0 },
      { uri: 'file:///b.rs', line: 1, character: 0 },
    ];
    expect(dedupeTargets(targets)).toEqual([
      { uri: 'file:///b.rs', line: 1, character: 0 },
      { uri: 'file:///a.rs', line: 2, character: 0 },
    ]);
  });

  it('同文件同行的不同列不去重', () => {
    const targets = [
      { uri: 'file:///a.rs', line: 1, character: 0 },
      { uri: 'file:///a.rs', line: 1, character: 8 },
    ];
    expect(dedupeTargets(targets)).toHaveLength(2);
  });

  it('空输入 → 空输出', () => {
    expect(dedupeTargets([])).toEqual([]);
  });
});

describe('normalizePreview — 预览归一', () => {
  it('去首尾空白', () => {
    expect(normalizePreview('   fn greet() {}   ')).toBe('fn greet() {}');
  });

  it('缺失 / null → 空串（不为列表去读盘）', () => {
    expect(normalizePreview(null)).toBe('');
    expect(normalizePreview(undefined)).toBe('');
  });

  it('超长截断到上限并加省略号', () => {
    const raw = 'x'.repeat(PREVIEW_MAX_CHARS + 50);
    const out = normalizePreview(raw);
    expect(out).toHaveLength(PREVIEW_MAX_CHARS);
    expect(out.endsWith('…')).toBe(true);
  });

  it('恰好等于上限不截断', () => {
    const raw = 'y'.repeat(PREVIEW_MAX_CHARS);
    expect(normalizePreview(raw)).toBe(raw);
  });
});

describe('toTargets — LspLocation → 语义目标', () => {
  it('取 range.start 作为行列', () => {
    const targets = toTargets([loc('file:///a.rs', 7, 4)]);
    expect(targets).toEqual([{ uri: 'file:///a.rs', line: 7, character: 4, preview: '' }]);
  });

  it('预览读取器按 (uri, line) 调用', () => {
    const previewOf = vi.fn(() => '  fn greet() {}');
    const targets = toTargets([loc('file:///a.rs', 7, 4)], previewOf);
    expect(previewOf).toHaveBeenCalledWith('file:///a.rs', 7);
    expect(targets[0].preview).toBe('fn greet() {}');
  });

  it('预览取不到时为空串（不抛错、不读盘）', () => {
    const targets = toTargets([loc('file:///a.rs', 0)], () => null);
    expect(targets[0].preview).toBe('');
  });
});

describe('limitTargets — 展示上限', () => {
  const mk = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      uri: `file:///${i}.rs`,
      line: i,
      character: 0,
      preview: '',
    }));

  it('未超上限 → 原样返回且不标记截断', () => {
    const input = mk(3);
    const { targets, truncated } = limitTargets(input, 3);
    expect(targets).toBe(input);
    expect(truncated).toBe(false);
  });

  it('超过上限 → 截断并标记', () => {
    const { targets, truncated } = limitTargets(mk(5), 3);
    expect(targets).toHaveLength(3);
    expect(truncated).toBe(true);
  });

  it('默认上限与 MAX_HIERARCHY_TARGETS 一致', () => {
    const { targets, truncated } = limitTargets(mk(MAX_HIERARCHY_TARGETS + 1));
    expect(targets).toHaveLength(MAX_HIERARCHY_TARGETS);
    expect(truncated).toBe(true);
  });
});

describe('buildHierarchyResult — 唯一的结果装配顺序', () => {
  it('去重 → 过滤自身 → 截断，role 由方向决定', () => {
    const locations = [
      loc(ORIGIN.uri, ORIGIN.line, ORIGIN.character), // 自身：必须被丢弃
      loc('file:///impl.rs', 1, 4),
      loc('file:///impl.rs', 1, 4), // 重复：必须去重
      loc('file:///impl.rs', 2, 4),
    ];
    const result = buildHierarchyResult('forward', locations, ORIGIN);
    expect(result.role).toBe('interface');
    expect(result.targets.map((t) => `${t.uri}:${t.line}:${t.character}`)).toEqual([
      'file:///impl.rs:1:4',
      'file:///impl.rs:2:4',
    ]);
    expect(result.truncated).toBe(false);
    expect(result.preloadedContent).toBeNull();
  });

  it('携带后端预读的首目标内容（单目标直跳复用，避免二次读盘）', () => {
    const result = buildHierarchyResult(
      'reverse',
      [loc('file:///trait.rs', 0, 6)],
      { uri: 'file:///impl.rs', line: 9, character: 4 },
      undefined,
      'trait Greeter {}',
    );
    expect(result.role).toBe('implementation');
    expect(result.preloadedContent).toBe('trait Greeter {}');
  });

  it('首条位置被过滤自身时丢弃预读内容（不能把当前文件内容塞进目标 tab）', () => {
    const locations = [
      loc(ORIGIN.uri, ORIGIN.line, ORIGIN.character),
      loc('file:///iface.rs', 4, 0),
    ];
    const result = buildHierarchyResult(
      'reverse',
      locations,
      ORIGIN,
      undefined,
      'current file body',
    );
    expect(result.targets.map((t) => t.uri)).toEqual(['file:///iface.rs']);
    expect(result.preloadedContent).toBeNull();
  });

  it('预读内容保留给真正的首目标', () => {
    const locations = [loc('file:///impl.rs', 1, 0), loc('file:///other.rs', 2, 0)];
    const result = buildHierarchyResult(
      'forward',
      locations,
      { uri: 'file:///iface.rs', line: 0, character: 0 },
      undefined,
      'impl body',
    );
    expect(result.preloadedContent).toBe('impl body');
  });

  it('零位置 → 空目标（消费侧据此静默）', () => {
    const result = buildHierarchyResult('forward', [], ORIGIN);
    expect(result.targets).toEqual([]);
    expect(result.truncated).toBe(false);
  });
});

describe('emptyHierarchyResult', () => {
  it('保留方向语义（none 策略下仍能区分正向/反向）', () => {
    expect(emptyHierarchyResult('forward')).toEqual({
      role: 'interface',
      targets: [],
      truncated: false,
    });
    expect(emptyHierarchyResult('reverse').role).toBe('implementation');
  });
});
