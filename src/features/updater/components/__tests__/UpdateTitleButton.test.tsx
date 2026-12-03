import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useUpdaterStore } from '../../store/updaterStore';
import type { ReleaseInfo } from '../../types';
import { UpdateTitleButton } from '../UpdateTitleButton';

vi.mock('../../api/updaterApi', () => ({
  updaterApi: {
    getStatus: vi.fn(),
    check: vi.fn(),
    download: vi.fn(),
    installAndRestart: vi.fn(),
  },
}));

const release: ReleaseInfo = {
  version: '1.0.13',
  currentVersion: '1.0.12',
  notes: 'Fixes and improvements',
  pubDateUnix: null,
  releaseUrl: 'https://github.com/tincopper/neeko/releases/tag/v1.0.13',
};

beforeEach(() => {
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

  it('opens the card with release notes on click', () => {
    useUpdaterStore.setState({
      status: { kind: 'available', release, installMode: 'inPlace' },
      skippedVersion: null,
    });
    render(<UpdateTitleButton />);
    fireEvent.click(screen.getByRole('button', { name: /Update available/ }));
    expect(screen.getByText('Neeko v1.0.13')).toBeInTheDocument();
    expect(screen.getByText('Fixes and improvements')).toBeInTheDocument();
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
  });

  it('shows the progress ring while downloading', () => {
    useUpdaterStore.setState({
      status: { kind: 'downloading', release, downloaded: 40, total: 100 },
      skippedVersion: null,
    });
    render(<UpdateTitleButton />);
    expect(screen.getByRole('button', { name: /Downloading v1\.0\.13/ })).toBeInTheDocument();
  });

  it('closes the card on Escape', () => {
    useUpdaterStore.setState({
      status: { kind: 'available', release, installMode: 'inPlace' },
      skippedVersion: null,
    });
    render(<UpdateTitleButton />);
    fireEvent.click(screen.getByRole('button', { name: /Update available/ }));
    expect(screen.getByText('Neeko v1.0.13')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('Neeko v1.0.13')).not.toBeInTheDocument();
  });
});
