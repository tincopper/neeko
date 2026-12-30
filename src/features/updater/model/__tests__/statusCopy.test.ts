// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { ReleaseInfo, UpdateStatus } from '../../types';
import { dialogSubtitleOf, dialogTitleOf, titleButtonTooltipOf } from '../statusCopy';

const release: ReleaseInfo = {
  version: '1.0.13',
  currentVersion: '1.0.12',
  notes: null,
  pubDateUnix: null,
  releaseUrl: 'https://github.com/tincopper/neeko/releases/tag/v1.0.13',
};

const available: UpdateStatus = { kind: 'available', release, installMode: 'inPlace' };

describe('dialogTitleOf', () => {
  it('names the target version for actionable states', () => {
    expect(dialogTitleOf(available)).toBe('Update to v1.0.13');
    expect(dialogTitleOf({ kind: 'downloading', release, downloaded: 1, total: 10 })).toBe(
      'Update to v1.0.13',
    );
    expect(dialogTitleOf({ kind: 'ready', release })).toBe('Update to v1.0.13');
  });

  it('falls back to the status title otherwise', () => {
    expect(dialogTitleOf({ kind: 'installing' })).toBe('Installing update');
    expect(dialogTitleOf({ kind: 'failed', message: 'x', retryable: true })).toBe(
      'Update incomplete',
    );
    expect(dialogTitleOf({ kind: 'idle' })).toBe('Check for updates');
    expect(dialogTitleOf({ kind: 'checking' })).toBe('Check for updates');
    expect(dialogTitleOf({ kind: 'upToDate' })).toBe('Check for updates');
  });
});

describe('dialogSubtitleOf', () => {
  it('summarises the changelog range for actionable states', () => {
    expect(dialogSubtitleOf(available)).toBe("What's new since v1.0.12");
    expect(dialogSubtitleOf({ kind: 'ready', release })).toBe("What's new since v1.0.12");
  });

  it('falls back to the status subtitle otherwise', () => {
    expect(dialogSubtitleOf({ kind: 'installing' })).toBe(
      'Neeko will restart automatically once installation completes',
    );
    expect(dialogSubtitleOf({ kind: 'failed', message: 'x', retryable: true })).toBe(
      'See the error details below',
    );
    expect(dialogSubtitleOf({ kind: 'idle' })).toBe('Waiting for update status');
  });
});

describe('titleButtonTooltipOf', () => {
  it('describes each actionable status', () => {
    expect(titleButtonTooltipOf(available)).toBe('Update available · v1.0.13');
    expect(titleButtonTooltipOf({ kind: 'downloading', release, downloaded: 1, total: 10 })).toBe(
      'Downloading v1.0.13',
    );
    expect(titleButtonTooltipOf({ kind: 'ready', release })).toBe(
      'v1.0.13 ready · Restart to update',
    );
    expect(titleButtonTooltipOf({ kind: 'installing' })).toBe('Installing update…');
  });

  it('falls back to the generic label', () => {
    expect(titleButtonTooltipOf({ kind: 'idle' })).toBe('Update');
    expect(titleButtonTooltipOf({ kind: 'upToDate' })).toBe('Update');
  });
});
