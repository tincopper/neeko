// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { CommentTranslationEntry } from '../../comment/commentTranslations';
import type { CommentFailureDetail } from '../../comment/failureDetails';
import type { CommentTranslationResult } from '../../comment/useCommentTranslation';
import type { CommentTranslationDiagnosticReport } from '../commentTranslationDiagnostics';
import {
  applyTranslateProgress,
  applyTranslateResult,
  createInitialTranslateState,
  resetTranslateCounts,
  stripPendingEntries,
  type CommentTranslateState,
} from '../commentTranslationState';

const FAILURE: CommentFailureDetail = {
  address: 'addr-1',
  source: 'format {0} value',
  kind: 'validation',
  reason: 'placeholder mismatch',
  rawResponse: '["丢了占位符"]',
  attempts: 1,
  groupKey: 3,
  fromLine: 3,
  toLine: 3,
};

const REPORT: CommentTranslationDiagnosticReport = {
  timestamp: '2026-12-23T10:00:00.000Z',
  filePath: '/repo/a.ts',
  targetLanguage: 'zh-CN',
  agentId: 'opencode',
  modelId: null,
  profile: 'comment-p1',
  failures: [FAILURE],
};

const BASE_STATE: CommentTranslateState = {
  running: true,
  mode: 'below',
  total: 5,
  done: 2,
  codeSegments: 1,
  skippedGroups: 1,
  failed: 1,
  cacheHits: 2,
  failureReport: REPORT,
};

function result(
  entries: CommentTranslationEntry[],
  failures: CommentFailureDetail[] = [],
): CommentTranslationResult {
  return {
    entries,
    skipped: { byKind: { directive: 2 }, codeSegments: 3, blankSegments: 0 },
    requestedSegments: 7,
    translatedSegments: 6,
    cacheHits: 4,
    failedAddresses: failures.map((failure) => failure.address),
    failureReasons: Object.fromEntries(
      failures.map((failure) => [failure.address, failure.reason]),
    ),
    failureKinds: Object.fromEntries(failures.map((failure) => [failure.address, failure.kind])),
    failures,
    aborted: false,
  };
}

describe('commentTranslationState', () => {
  it('should create the initial state with zero counters and empty diagnostics', () => {
    expect(createInitialTranslateState('inline')).toEqual({
      running: false,
      mode: 'inline',
      total: 0,
      done: 0,
      codeSegments: 0,
      skippedGroups: 0,
      failed: 0,
      cacheHits: 0,
      failureReport: null,
    });
  });

  it('should reset the counters and diagnostics while keeping mode', () => {
    expect(resetTranslateCounts(BASE_STATE)).toEqual({
      running: true,
      mode: 'below',
      total: 0,
      done: 0,
      codeSegments: 0,
      skippedGroups: 0,
      failed: 0,
      cacheHits: 0,
      failureReport: null,
    });
  });

  it('should map progress fields from the engine snapshot', () => {
    expect(
      applyTranslateProgress(BASE_STATE, { total: 4, done: 3, failed: 1, cached: 2 }),
    ).toMatchObject({ total: 4, done: 3, failed: 1, cacheHits: 2, running: true });
  });

  it('should update full overview stats for a full run', () => {
    const entries: CommentTranslationEntry[] = [
      { from: 0, to: 10, text: '译文', groupKey: 1 },
      { from: 20, to: 30, text: '', reason: 'bad', groupKey: 3 },
    ];
    const next = applyTranslateResult(BASE_STATE, result(entries), {
      scoped: false,
      cacheOnly: false,
    });
    expect(next).toMatchObject({
      running: false,
      failed: 1,
      total: 7,
      done: 6,
      codeSegments: 3,
      skippedGroups: 2,
      cacheHits: 4,
    });
  });

  it('should store failure details and the diagnostic report for a full run', () => {
    const failure: CommentFailureDetail = {
      ...FAILURE,
      address: 'addr-2',
      reason: 'transport down',
      kind: 'transport',
    };
    const report: CommentTranslationDiagnosticReport = {
      ...REPORT,
      failures: [failure],
    };
    const next = applyTranslateResult(BASE_STATE, result([], [failure]), {
      scoped: false,
      cacheOnly: false,
      failureReport: report,
    });

    expect(next.failureReport?.failures).toEqual([failure]);
    expect(next.failureReport).toBe(report);
  });

  it('should keep overview stats for a scoped run (only update failed)', () => {
    const entries: CommentTranslationEntry[] = [
      { from: 20, to: 30, text: '', reason: 'bad', groupKey: 3 },
    ];
    const next = applyTranslateResult(BASE_STATE, result(entries), {
      scoped: true,
      cacheOnly: false,
    });
    expect(next).toMatchObject({
      running: false,
      failed: 1,
      total: BASE_STATE.total,
      done: BASE_STATE.done,
      cacheHits: BASE_STATE.cacheHits,
    });
  });

  it('should update overview stats but keep existing diagnostics for cacheOnly', () => {
    const next = applyTranslateResult(BASE_STATE, result([]), {
      scoped: true,
      cacheOnly: true,
    });
    expect(next).toMatchObject({ running: false, total: 7, done: 6, cacheHits: 4 });
    expect(next.failureReport).toBe(BASE_STATE.failureReport);
  });

  it('should strip pending entries only', () => {
    const entries: CommentTranslationEntry[] = [
      { from: 0, to: 10, text: '', groupKey: 1, pending: true },
      { from: 20, to: 30, text: '译文', groupKey: 3 },
    ];
    expect(stripPendingEntries(entries)).toEqual([{ from: 20, to: 30, text: '译文', groupKey: 3 }]);
  });
});
