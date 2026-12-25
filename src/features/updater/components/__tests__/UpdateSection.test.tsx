import { fireEvent, render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';

import { updaterApi } from '../../api/updaterApi';
import { useUpdaterStore } from '../../store/updaterStore';
import type { Changelog, ReleaseInfo } from '../../types';
import { UpdateSection } from '../UpdateSection';

vi.mock('../../api/updaterApi', () => ({
  updaterApi: {
    getStatus: vi.fn(),
    check: vi.fn(),
    checkBackground: vi.fn(),
    download: vi.fn(),
    installAndRestart: vi.fn(),
    changelog: vi.fn(),
  },
}));

vi.mock('@/features/browser/api/browserApi', () => ({
  openInDefaultBrowser: vi.fn(),
}));

const mockChangelog = vi.mocked(updaterApi.changelog);

const release: ReleaseInfo = {
  version: '1.0.13',
  currentVersion: '1.0.12',
  notes: null,
  pubDateUnix: null,
  releaseUrl: 'https://github.com/tincopper/neeko/releases/tag/v1.0.13',
};

const changelog: Changelog = {
  currentVersion: '1.0.12',
  latestVersion: '1.0.13',
  totalVersions: 1,
  source: 'releases',
  releases: [
    {
      version: '1.0.13',
      pubDateUnix: null,
      entries: [{ category: 'feature', text: 'new updater dialog' }],
    },
  ],
};

beforeEach(() => {
  mockChangelog.mockReset();
  mockChangelog.mockResolvedValue(changelog);
  useUpdaterStore.setState({
    status: { kind: 'available', release, installMode: 'inPlace' },
    skippedVersion: null,
  });
});

describe('UpdateSection', () => {
  it('opens the shared update dialog from the compact card', async () => {
    render(<UpdateSection />);
    expect(screen.getByText('Check for updates')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View changelog' }));
    expect(screen.getByText('Update to v1.0.13')).toBeInTheDocument();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByText('new updater dialog');
  });
});
