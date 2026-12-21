import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openInDefaultBrowser } from '@/features/browser/api/browserApi';

import type { ReleaseInfo, UpdateStatus } from '../../types';
import { UpdateCard, type UpdateCardProps } from '../UpdateCard';

vi.mock('@/features/browser/api/browserApi', () => ({
  openInDefaultBrowser: vi.fn(),
}));

const mockOpenBrowser = vi.mocked(openInDefaultBrowser);

const release: ReleaseInfo = {
  version: '1.0.13',
  currentVersion: '1.0.12',
  notes: 'Fixes and improvements',
  pubDateUnix: null,
  releaseUrl: 'https://github.com/tincopper/neeko/releases/tag/v1.0.13',
};

function mountCard(status: UpdateStatus, overrides: Partial<UpdateCardProps> = {}) {
  const props: UpdateCardProps = {
    status,
    busy: false,
    percent: null,
    skippedVersion: null,
    actionError: null,
    onCheck: vi.fn(),
    onDownload: vi.fn(),
    onInstall: vi.fn(),
    onSkip: vi.fn(),
    onUnskip: vi.fn(),
    onOpenChangelog: vi.fn(),
    ...overrides,
  };
  render(<UpdateCard {...props} />);
  return props;
}

beforeEach(() => {
  mockOpenBrowser.mockReset();
});

describe('UpdateCard', () => {
  it('renders idle copy and triggers a check', () => {
    const props = mountCard({ kind: 'idle' });
    expect(screen.getByText('Not checked yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(props.onCheck).toHaveBeenCalledTimes(1);
  });

  it('renders available update actions without raw notes', () => {
    const props = mountCard({ kind: 'available', release, installMode: 'inPlace' });
    expect(screen.getByText('Neeko v1.0.13')).toBeInTheDocument();
    expect(screen.queryByText('Fixes and improvements')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Download and install/ }));
    expect(props.onDownload).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'View changelog' }));
    expect(props.onOpenChangelog).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));
    expect(props.onSkip).toHaveBeenCalledWith('1.0.13');
  });

  it('opens the release page for manual installs', () => {
    mountCard({ kind: 'available', release, installMode: 'manual' });
    fireEvent.click(screen.getByRole('button', { name: 'Open releases page' }));
    expect(mockOpenBrowser).toHaveBeenCalledWith(release.releaseUrl);
  });

  it('shows undo skip when the version was skipped', () => {
    const props = mountCard(
      { kind: 'available', release, installMode: 'inPlace' },
      { skippedVersion: '1.0.13' },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Unskip' }));
    expect(props.onUnskip).toHaveBeenCalledTimes(1);
  });

  it('renders the downloading state', () => {
    const downloading = mountCard(
      {
        kind: 'downloading',
        release,
        downloaded: 40_000_000,
        total: 100_000_000,
      },
      { percent: 40 },
    );
    expect(screen.getByText('Downloading v1.0.13')).toBeInTheDocument();
    expect(screen.getByText('40.0 MB / 100.0 MB')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(downloading.onDownload).not.toHaveBeenCalled();
  });

  it('triggers install when ready', () => {
    const props = mountCard({ kind: 'ready', release });
    fireEvent.click(screen.getByRole('button', { name: /Restart to update/ }));
    expect(props.onInstall).toHaveBeenCalledTimes(1);
  });

  it('renders installing copy', () => {
    mountCard({ kind: 'installing' });
    expect(screen.getByText('Installing… Neeko will restart automatically.')).toBeInTheDocument();
  });

  it('shows the failure message and retries when retryable', () => {
    const props = mountCard({ kind: 'failed', message: 'offline', retryable: true });
    expect(screen.getByText('offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(props.onCheck).toHaveBeenCalledTimes(1);
  });
});
