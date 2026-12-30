// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { Changelog } from '../../types';
import { formatBytes, formatChangelogRange, formatReleaseDate } from '../format';

const changelog: Changelog = {
  currentVersion: '1.0.10',
  latestVersion: '1.0.13',
  totalVersions: 119,
  source: 'releases',
  releases: [
    { version: '1.0.13', pubDateUnix: null, entries: [] },
    { version: '1.0.12', pubDateUnix: null, entries: [] },
    { version: '1.0.11', pubDateUnix: null, entries: [] },
  ],
};

describe('formatBytes', () => {
  it('formats megabytes with one decimal', () => {
    expect(formatBytes(1_500_000)).toBe('1.5 MB');
  });

  it('degrades non-positive and non-finite values to 0 MB', () => {
    expect(formatBytes(0)).toBe('0 MB');
    expect(formatBytes(-1)).toBe('0 MB');
    expect(formatBytes(Number.NaN)).toBe('0 MB');
  });
});

describe('formatReleaseDate', () => {
  it('formats unix seconds as an ISO date', () => {
    expect(formatReleaseDate(1_700_000_000)).toBe('2023-11-14');
  });

  it('returns null for missing or invalid timestamps', () => {
    expect(formatReleaseDate(null)).toBeNull();
    expect(formatReleaseDate(0)).toBeNull();
    expect(formatReleaseDate(Number.NaN)).toBeNull();
  });
});

describe('formatChangelogRange', () => {
  it('returns total, shown and v-prefixed oldest/newest versions', () => {
    expect(formatChangelogRange(changelog)).toEqual({
      total: 119,
      shown: 3,
      from: 'v1.0.11',
      to: 'v1.0.13',
    });
  });

  it('returns zeroed range for null or empty releases', () => {
    expect(formatChangelogRange(null)).toEqual({
      total: 0,
      shown: 0,
      from: null,
      to: null,
    });
    expect(formatChangelogRange({ ...changelog, releases: [] })).toEqual({
      total: 119,
      shown: 0,
      from: null,
      to: null,
    });
  });
});
