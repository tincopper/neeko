import { fireEvent, render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';

import { updaterApi } from '../../api/updaterApi';
import { useUpdaterStore } from '../../store/updaterStore';
import type { Changelog, ReleaseInfo } from '../../types';
import { UpdateTitleButton } from '../UpdateTitleButton';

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
  notes: 'Fixes and improvements',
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
      entries: [{ category: 'fix', text: 'crash on quit' }],
    },
  ],
};

beforeEach(() => {
  mockChangelog.mockReset();
  mockChangelog.mockResolvedValue(changelog);
  useUpdaterStore.setState({ status: { kind: 'idle' }, skippedVersion: null });
});

describe('UpdateTitleButton', () => {
  it('renders nothing when there is no update to show', () => {
    render(<UpdateTitleButton />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders the entry when an update is available', () => {
    useUpdaterStore.setState({
      status: { kind: 'available', release, installMode: 'inPlace' },
      skippedVersion: null,
    });
    render(<UpdateTitleButton />);
    expect(
      screen.getByRole('button', { name: /Update available · v1\.0\.13/ }),
    ).toBeInTheDocument();
  });

  it('opens the modal update dialog on click', async () => {
    useUpdaterStore.setState({
      status: { kind: 'available', release, installMode: 'inPlace' },
      skippedVersion: null,
    });
    render(<UpdateTitleButton />);
    fireEvent.click(screen.getByRole('button', { name: /Update available/ }));
    expect(screen.getByText('Update to v1.0.13')).toBeInTheDocument();
    expect(screen.getByText("What's new since v1.0.12")).toBeInTheDocument();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('crash on quit')).toBeInTheDocument();
  });

  it('skips the version and hides itself', () => {
    useUpdaterStore.setState({
      status: { kind: 'available', release, installMode: 'inPlace' },
      skippedVersion: null,
    });
    render(<UpdateTitleButton />);
    fireEvent.click(screen.getByRole('button', { name: /Update available/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));
    expect(useUpdaterStore.getState().skippedVersion).toBe('1.0.13');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText('Update to v1.0.13')).not.toBeInTheDocument();
  });

  it('shows the progress ring while downloading', () => {
    useUpdaterStore.setState({
      status: { kind: 'downloading', release, downloaded: 40, total: 100 },
      skippedVersion: null,
    });
    render(<UpdateTitleButton />);
    expect(screen.getByRole('button', { name: /Downloading v1\.0\.13/ })).toBeInTheDocument();
  });

  it('closes the dialog on Escape', async () => {
    useUpdaterStore.setState({
      status: { kind: 'available', release, installMode: 'inPlace' },
      skippedVersion: null,
    });
    render(<UpdateTitleButton />);
    fireEvent.click(screen.getByRole('button', { name: /Update available/ }));
    expect(screen.getByText('Update to v1.0.13')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.queryByText('Update to v1.0.13')).not.toBeInTheDocument();
  });

  it('does not render the entry for skipped versions', () => {
    useUpdaterStore.setState({
      status: { kind: 'available', release, installMode: 'inPlace' },
      skippedVersion: '1.0.13',
    });
    render(<UpdateTitleButton />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
