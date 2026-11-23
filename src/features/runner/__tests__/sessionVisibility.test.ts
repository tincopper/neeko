// @vitest-environment node
/**
 * `isSessionVisibleFor` —— #14 门控的唯一实现（纯函数，100% 覆盖）。
 */
import { describe, expect, it } from 'vitest';

import { consoleLinesFor, isSessionVisibleFor } from '../sessionVisibility';
import type { DapSessionInfo } from '../types';

function session(projectId: string): DapSessionInfo {
  return {
    sessionId: 's1',
    projectId,
    projectPath: '/repo',
    configName: 'cfg',
    status: 'stopped',
  };
}

describe('isSessionVisibleFor — 会话只对「自己的项目」可见（#14）', () => {
  it('会话项目与目标项目一致 → 可见', () => {
    expect(isSessionVisibleFor(session('p1'), 'p1')).toBe(true);
  });

  it('会话属于别的项目 → 不可见（切项目后旧会话不得污染新项目 UI）', () => {
    expect(isSessionVisibleFor(session('other'), 'p1')).toBe(false);
  });

  it('无会话 / 无项目 id → 不可见（任一侧缺失都不成立）', () => {
    expect(isSessionVisibleFor(null, 'p1')).toBe(false);
    expect(isSessionVisibleFor(session('p1'), null)).toBe(false);
    expect(isSessionVisibleFor(null, null)).toBe(false);
  });

  it('已终止的会话仍按项目判定（可见性只回答「属于谁」，状态由消费方各自负责）', () => {
    expect(isSessionVisibleFor({ ...session('p1'), status: 'terminated' }, 'p1')).toBe(true);
  });
});

describe('consoleLinesFor — console 行只对「自己的项目」可见（唯一判定）', () => {
  const line = (text: string, projectId: string | null) => ({ text, projectId });

  it('只返回当前项目的行，并保持原顺序', () => {
    const lines = [line('a1', 'p1'), line('b1', 'p2'), line('a2', 'p1')];
    expect(consoleLinesFor(lines, 'p1').map((l) => l.text)).toEqual(['a1', 'a2']);
  });

  it('其它项目的行不返回（但入参数组不被修改：历史必须保留）', () => {
    const lines = [line('a1', 'p1'), line('b1', 'p2')];
    const snapshot = [...lines];
    expect(consoleLinesFor(lines, 'p2').map((l) => l.text)).toEqual(['b1']);
    expect(lines).toEqual(snapshot);
  });

  it('activeProjectId 为 null → 空（无激活项目）', () => {
    expect(consoleLinesFor([line('a1', 'p1')], null)).toEqual([]);
  });

  it('projectId 为 null 的行永不命中（认领前写入，不得被误归到任何项目）', () => {
    expect(consoleLinesFor([line('orphan', null), line('a1', 'p1')], 'p1')).toEqual([
      line('a1', 'p1'),
    ]);
  });
});
