// @vitest-environment node
/**
 * `lspLogPartition` 纯函数层：域归属、两段划分、折叠段标题。
 *
 * 断言只认 `source` 字段（语言无关），并钉住两条不变量：
 * 1. **不丢证据**：两段条目数之和恒等于输入长度（折叠 ≠ 隐藏）；
 * 2. **不重排序**：两段各自保持原始相对顺序（时间线是因果链）。
 */
import { describe, expect, it } from 'vitest';

import type { LspServerLogEntry } from '@/shared/types/lspLog';
import {
  COLLAPSED_SOURCES,
  collapsedSectionLabel,
  isCollapsedSource,
  logSourceOf,
  partitionLspLogs,
} from '@/shared/utils/lspLogPartition';

function entry(message: string, source?: LspServerLogEntry['source']): LspServerLogEntry {
  const base: LspServerLogEntry = { timestamp: '0', level: 'info', message };
  return source === undefined ? base : { ...base, source };
}

describe('logSourceOf — 缺字段回落与 Rust 同值的缺省域', () => {
  it('should_fall_back_to_protocol_when_source_missing', () => {
    expect(logSourceOf(entry('legacy'))).toBe('protocol');
  });

  it('should_keep_explicit_source_untouched', () => {
    expect(logSourceOf(entry('x', 'server-internal'))).toBe('server-internal');
    expect(logSourceOf(entry('y', 'lifecycle'))).toBe('lifecycle');
  });
});

describe('isCollapsedSource — 只有 server-internal 默认折叠', () => {
  it('should_collapse_server_internal_only', () => {
    expect(COLLAPSED_SOURCES).toEqual(['server-internal']);
    expect(isCollapsedSource(entry('a', 'server-internal'))).toBe(true);
    expect(isCollapsedSource(entry('b', 'lifecycle'))).toBe(false);
    expect(isCollapsedSource(entry('c', 'protocol'))).toBe(false);
    // 缺字段 ⇒ protocol ⇒ 不折叠（旧载荷行为与改动前一致）
    expect(isCollapsedSource(entry('d'))).toBe(false);
  });
});

describe('partitionLspLogs — 两段划分', () => {
  it('should_keep_total_count_and_per_partition_order', () => {
    const entries = [
      entry('probe refused', 'protocol'),
      entry('Cannot nest generated-sources/annotations', 'server-internal'),
      entry('initialization failed', 'lifecycle'),
      entry('Unable to simplify switch on enum', 'server-internal'),
      entry('restart budget exhausted', 'lifecycle'),
    ];

    const { visible, collapsed } = partitionLspLogs(entries);

    // 不丢证据：折叠 ≠ 隐藏
    expect(visible.length + collapsed.length).toBe(entries.length);
    expect(collapsed.length).toBe(2);

    // 不重排序：两段各自保持原始相对顺序（时间线 = 因果链）
    expect(visible.map((e) => e.message)).toEqual([
      'probe refused',
      'initialization failed',
      'restart budget exhausted',
    ]);
    expect(collapsed.map((e) => e.message)).toEqual([
      'Cannot nest generated-sources/annotations',
      'Unable to simplify switch on enum',
    ]);
  });

  it('should_return_everything_visible_when_no_internal_entries', () => {
    const entries = [entry('a', 'lifecycle'), entry('b'), entry('c', 'protocol')];
    const { visible, collapsed } = partitionLspLogs(entries);
    expect(collapsed).toEqual([]);
    expect(visible).toHaveLength(3);
  });

  it('should_handle_empty_input', () => {
    expect(partitionLspLogs([])).toEqual({ visible: [], collapsed: [] });
  });

  it('should_not_downgrade_level_while_partitioning', () => {
    // 域与 level 正交：error 级内部日志折叠后仍是 error（按 level 过滤时证据不消失）
    const internal = entry('boom', 'server-internal');
    const withError: LspServerLogEntry = { ...internal, level: 'error' };
    const { collapsed } = partitionLspLogs([withError]);
    expect(collapsed[0].level).toBe('error');
  });
});

describe('collapsedSectionLabel — 条数是证据下界', () => {
  it('should_name_the_count_so_magnitude_is_visible', () => {
    expect(collapsedSectionLabel(20)).toContain('20');
    expect(collapsedSectionLabel(1)).toContain('1');
  });

  it('should_explain_why_they_are_collapsed', () => {
    const label = collapsedSectionLabel(3);
    expect(label).toContain('Eclipse');
    // 「不影响编辑与调试」是用户判断要不要管的唯一依据
    expect(label).toContain('不影响');
  });

  it('should_return_empty_for_zero_so_no_empty_header_is_rendered', () => {
    expect(collapsedSectionLabel(0)).toBe('');
    expect(collapsedSectionLabel(-1)).toBe('');
  });
});
