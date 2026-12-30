// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { ReleaseInfo, UpdateStatus } from '../../types';
import { downloadPercent, isBusy, releaseOf, shouldShowIndicator } from '../notifyPolicy';

const release: ReleaseInfo = {
  version: '1.0.13',
  currentVersion: '1.0.12',
  notes: null,
  pubDateUnix: null,
  releaseUrl: 'https://github.com/tincopper/neeko/releases/tag/v1.0.13',
};

const available: UpdateStatus = { kind: 'available', release, installMode: 'inPlace' };

describe('shouldShowIndicator', () => {
  it('shows an available update', () => {
    expect(shouldShowIndicator(available, null)).toBe(true);
  });

  it('hides the exact skipped version', () => {
    expect(shouldShowIndicator(available, '1.0.13')).toBe(false);
  });

  it('re-shows when a different version arrives', () => {
    expect(shouldShowIndicator(available, '1.0.12')).toBe(true);
  });

  it('always shows in-flight download and ready states', () => {
    expect(
      shouldShowIndicator({ kind: 'downloading', release, downloaded: 1, total: 10 }, '1.0.13'),
    ).toBe(true);
    expect(shouldShowIndicator({ kind: 'ready', release }, '1.0.13')).toBe(true);
  });

  it('hides terminal states', () => {
    const hidden: UpdateStatus[] = [
      { kind: 'idle' },
      { kind: 'checking' },
      { kind: 'upToDate' },
      { kind: 'unsupported' },
      { kind: 'installing' },
      { kind: 'failed', message: 'x', retryable: true },
    ];
    for (const status of hidden) {
      expect(shouldShowIndicator(status, null)).toBe(false);
    }
  });
});

describe('downloadPercent', () => {
  it('computes and clamps the percentage', () => {
    expect(downloadPercent({ kind: 'downloading', release, downloaded: 50, total: 200 })).toBe(25);
    expect(downloadPercent({ kind: 'downloading', release, downloaded: 300, total: 200 })).toBe(
      100,
    );
  });

  it('returns null when the total is unknown or zero', () => {
    expect(
      downloadPercent({ kind: 'downloading', release, downloaded: 50, total: null }),
    ).toBeNull();
    expect(downloadPercent({ kind: 'downloading', release, downloaded: 50, total: 0 })).toBeNull();
  });

  it('returns null for non-downloading states', () => {
    expect(downloadPercent(available)).toBeNull();
  });
});

describe('isBusy', () => {
  it('is true only for in-flight operations', () => {
    expect(isBusy({ kind: 'checking' })).toBe(true);
    expect(isBusy({ kind: 'installing' })).toBe(true);
    expect(isBusy(available)).toBe(false);
    expect(isBusy({ kind: 'ready', release })).toBe(false);
    expect(isBusy({ kind: 'failed', message: 'x', retryable: true })).toBe(false);
  });
});

describe('releaseOf', () => {
  it('returns the release for actionable states', () => {
    expect(releaseOf(available)).toBe(release);
    expect(releaseOf({ kind: 'downloading', release, downloaded: 1, total: 10 })).toBe(release);
    expect(releaseOf({ kind: 'ready', release })).toBe(release);
  });

  it('returns null for states without an actionable release', () => {
    const withoutRelease: UpdateStatus[] = [
      { kind: 'idle' },
      { kind: 'checking' },
      { kind: 'upToDate' },
      { kind: 'unsupported' },
      { kind: 'installing' },
      { kind: 'failed', message: 'x', retryable: true },
    ];
    for (const status of withoutRelease) {
      expect(releaseOf(status)).toBeNull();
    }
  });
});
