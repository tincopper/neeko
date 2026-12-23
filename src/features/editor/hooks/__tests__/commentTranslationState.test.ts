// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { CommentTranslationEntry } from '../../comment/commentTranslations';
import type { CommentTranslationResult } from '../../comment/useCommentTranslation';
import {
  applyTranslateProgress,
  applyTranslateResult,
  createInitialTranslateState,
  resetTranslateCounts,
  stripPendingEntries,
  type CommentTranslateState,
} from '../commentTranslationState';

const BASE_STATE: CommentTranslateState = {
  running: true,
  mode: 'below',
  total: 5,
  done: 2,
  codeSegments: 1,
  skippedGroups: 1,
  failed: 1,
  cacheHits: 2,
};

function result(entries: CommentTranslationEntry[]): CommentTranslationResult {
  return {
    entries,
    skipped: { byKind: { directive: 2 }, codeSegments: 3, blankSegments: 0 },
    requestedSegments: 7,
    translatedSegments: 6,
    cacheHits: 4,
    failedAddresses: [],
    failureReasons: {},
    failureKinds: {},
    aborted: false,
  };
}

describe('commentTranslationState', () => {
  it('should create the initial state with zero counters', () => {
    expect(createInitialTranslateState('inline')).toEqual({
      running: false,
      mode: 'inline',
      total: 0,
      done: 0,
      codeSegments: 0,
      skippedGroups: 0,
      failed: 0,
      cacheHits: 0,
    });
  });

  it('should reset only the counters and keep mode', () => {
    expect(resetTranslateCounts(BASE_STATE)).toEqual({
      running: true,
      mode: 'below',
      total: 0,
      done: 0,
      codeSegments: 0,
      skippedGroups: 0,
      failed: 0,
      cacheHits: 0,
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

  it('should update overview stats for cacheOnly even when a scope is provided', () => {
    const next = applyTranslateResult(BASE_STATE, result([]), {
      scoped: true,
      cacheOnly: true,
    });
    expect(next).toMatchObject({ running: false, total: 7, done: 6, cacheHits: 4 });
  });

  it('should strip pending entries only', () => {
    const entries: CommentTranslationEntry[] = [
      { from: 0, to: 10, text: '', groupKey: 1, pending: true },
      { from: 20, to: 30, text: '译文', groupKey: 3 },
    ];
    expect(stripPendingEntries(entries)).toEqual([{ from: 20, to: 30, text: '译文', groupKey: 3 }]);
  });
});
