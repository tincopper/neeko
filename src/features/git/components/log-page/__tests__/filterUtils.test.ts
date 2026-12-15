// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  COMMIT_COUNT_CAP,
  branchFilterLabel,
  branchFilterQuery,
  datePresetToSince,
  datePresetTriggerLabel,
  formatCommitCount,
  formatLogAbsoluteTime,
  formatLogRelativeTime,
  normalizePathInput,
  normalizeSearchInput,
  parseDetailRefs,
  toolbarDensityForWidth,
} from '../filterUtils';

describe('datePresetToSince', () => {
  const now = new Date('2026-12-15T14:39:00.000Z');

  it('maps all → null', () => {
    expect(datePresetToSince('all', now)).toBeNull();
  });

  it('maps ranges to ISO timestamps N days before now', () => {
    expect(datePresetToSince('24h', now)).toBe('2026-12-14T14:39:00.000Z');
    expect(datePresetToSince('7d', now)).toBe('2026-12-08T14:39:00.000Z');
    expect(datePresetToSince('30d', now)).toBe('2026-11-15T14:39:00.000Z');
    expect(datePresetToSince('1y', now)).toBe('2025-12-15T14:39:00.000Z');
  });

  it('formats trigger labels for date presets', () => {
    expect(datePresetTriggerLabel('all')).toBe('Date All');
    expect(datePresetTriggerLabel('24h')).toBe('Date 24 Hours');
    expect(datePresetTriggerLabel('7d')).toBe('Date 7 Days');
    expect(datePresetTriggerLabel('30d')).toBe('Date 30 Days');
    expect(datePresetTriggerLabel('1y')).toBe('Date 1 Year');
  });
});

describe('formatCommitCount', () => {
  it('shows singular / plural below the cap', () => {
    expect(formatCommitCount(0)).toBe('0 commits');
    expect(formatCommitCount(1)).toBe('1 commit');
    expect(formatCommitCount(12)).toBe('12 commits');
    expect(formatCommitCount(COMMIT_COUNT_CAP - 1)).toBe('499 commits');
  });

  it('shows 500+ at or above the cap', () => {
    expect(formatCommitCount(500)).toBe('500+ commits');
    expect(formatCommitCount(9999)).toBe('500+ commits');
  });
});

describe('input normalizers', () => {
  it('trims and collapses blank inputs to null', () => {
    expect(normalizeSearchInput('  fix  ')).toBe('fix');
    expect(normalizeSearchInput('   ')).toBeNull();
    expect(normalizePathInput(' src/main.rs ')).toBe('src/main.rs');
    expect(normalizePathInput('')).toBeNull();
  });
});

describe('log time formatting', () => {
  it('formats absolute time as YYYY-MM-DD HH:mm', () => {
    const d = new Date(2026, 11, 15, 14, 39);
    expect(formatLogAbsoluteTime(d.toISOString())).toBe('2026-12-15 14:39');
    expect(formatLogAbsoluteTime('not-a-date')).toBe('not-a-date');
  });

  it('formats relative time with today/yesterday/N days/absolute fallback', () => {
    const now = new Date(2026, 11, 15, 18, 0);
    expect(formatLogRelativeTime(new Date(2026, 11, 15, 14, 39).toISOString(), now)).toBe(
      'Today 14:39',
    );
    expect(formatLogRelativeTime(new Date(2026, 11, 14, 22, 12).toISOString(), now)).toBe(
      'Yesterday 22:12',
    );
    expect(formatLogRelativeTime(new Date(2026, 11, 12, 9, 5).toISOString(), now)).toBe(
      '3 days ago',
    );
    expect(formatLogRelativeTime(new Date(2026, 11, 1, 9, 5).toISOString(), now)).toBe(
      '2026-12-01 09:05',
    );
  });
});

describe('branchFilter helpers', () => {
  it('maps scope filters to ref_scope and ref filters to revision', () => {
    expect(branchFilterQuery({ kind: 'head' })).toEqual({ revision: null, ref_scope: null });
    expect(branchFilterQuery({ kind: 'all' })).toEqual({ revision: null, ref_scope: 'all' });
    expect(branchFilterQuery({ kind: 'local' })).toEqual({ revision: null, ref_scope: 'local' });
    expect(branchFilterQuery({ kind: 'remote' })).toEqual({ revision: null, ref_scope: 'remote' });
    expect(branchFilterQuery({ kind: 'ref', name: 'main', refKind: 'local' })).toEqual({
      revision: 'main',
      ref_scope: null,
    });
  });

  it('formats trigger labels', () => {
    expect(branchFilterLabel({ kind: 'head' })).toBe('Branch HEAD');
    expect(branchFilterLabel({ kind: 'all' })).toBe('Branch All');
    expect(branchFilterLabel({ kind: 'local' })).toBe('Branch Local');
    expect(branchFilterLabel({ kind: 'remote' })).toBe('Branch Remote');
    expect(branchFilterLabel({ kind: 'ref', name: 'origin/main', refKind: 'remote' })).toBe(
      'Branch origin/main',
    );
    expect(branchFilterLabel({ kind: 'ref', name: 'v1.0.0', refKind: 'tag' })).toBe('Tag v1.0.0');
  });
});

describe('parseDetailRefs', () => {
  it('parses decorate string into kinds and dedupes', () => {
    expect(
      parseDetailRefs('HEAD -> main, origin/main, tag: v1.0.0, main, refs/heads/feature/x'),
    ).toEqual([
      { name: 'main', kind: 'branch' },
      { name: 'origin/main', kind: 'remote' },
      { name: 'v1.0.0', kind: 'tag' },
      { name: 'feature/x', kind: 'branch' },
    ]);
  });

  it('handles empty refs', () => {
    expect(parseDetailRefs('')).toEqual([]);
  });
});

describe('toolbarDensityForWidth', () => {
  it('expands for unmeasured/wide and collapses below the breakpoint', () => {
    expect(toolbarDensityForWidth(0)).toBe('expanded');
    expect(toolbarDensityForWidth(800)).toBe('expanded');
    expect(toolbarDensityForWidth(660)).toBe('expanded');
    expect(toolbarDensityForWidth(659)).toBe('compact');
    expect(toolbarDensityForWidth(400)).toBe('compact');
  });
});
