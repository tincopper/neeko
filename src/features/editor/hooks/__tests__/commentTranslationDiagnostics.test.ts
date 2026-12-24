// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CommentFailureDetail } from '../../comment/failureDetails';
import { COMMENT_TRANSLATION_PROFILE } from '../../comment/translationCache';
import {
  buildDiagnosticReport,
  formatDiagnosticReport,
  logDiagnosticReport,
} from '../commentTranslationDiagnostics';

const FAILURE: CommentFailureDetail = {
  address: 'a1',
  source: '// use {0}',
  kind: 'validation',
  reason: 'placeholder mismatch: missing {0}',
  rawResponse: '["用 {}"]',
  attempts: 2,
  groupKey: 3,
  fromLine: 3,
  toLine: 5,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('commentTranslationDiagnostics', () => {
  it('builds a report with full context and profile', () => {
    const report = buildDiagnosticReport({
      filePath: '/repo/a.ts',
      targetLanguage: 'zh-CN',
      agentId: 'opencode',
      modelId: 'gpt-5',
      failures: [FAILURE],
      now: new Date('2026-12-23T10:00:00.000Z'),
    });

    expect(report).toEqual({
      timestamp: '2026-12-23T10:00:00.000Z',
      filePath: '/repo/a.ts',
      targetLanguage: 'zh-CN',
      agentId: 'opencode',
      modelId: 'gpt-5',
      profile: COMMENT_TRANSLATION_PROFILE,
      failures: [FAILURE],
    });
  });

  it('normalizes a missing modelId to null', () => {
    const report = buildDiagnosticReport({
      filePath: '/repo/a.ts',
      targetLanguage: 'zh-CN',
      agentId: 'opencode',
      failures: [],
    });
    expect(report.modelId).toBeNull();
  });

  it('formats every context and failure field into copyable text', () => {
    const report = buildDiagnosticReport({
      filePath: '/repo/src/a.ts',
      targetLanguage: 'ja',
      agentId: 'claude',
      modelId: 'sonnet',
      failures: [FAILURE],
      now: new Date('2026-12-23T10:00:00.000Z'),
    });

    const text = formatDiagnosticReport(report);
    for (const expected of [
      '/repo/src/a.ts',
      'ja',
      'claude',
      'sonnet',
      COMMENT_TRANSLATION_PROFILE,
      '"groupKey": 3',
      '"fromLine": 3',
      '"toLine": 5',
      '// use {0}',
      'validation',
      'placeholder mismatch',
      '用 {}',
      '"attempts": 2',
    ]) {
      expect(text).toContain(expected);
    }
  });

  it('does not log when there are no failures', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = buildDiagnosticReport({
      filePath: '/repo/a.ts',
      targetLanguage: 'zh-CN',
      agentId: 'opencode',
      failures: [],
    });

    logDiagnosticReport(report);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('logs the structured report once when failures exist', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = buildDiagnosticReport({
      filePath: '/repo/a.ts',
      targetLanguage: 'zh-CN',
      agentId: 'opencode',
      failures: [FAILURE],
    });

    logDiagnosticReport(report);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith('[CommentTranslation] 翻译失败诊断', report);
  });
});
