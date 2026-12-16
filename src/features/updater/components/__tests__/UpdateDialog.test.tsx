import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openInDefaultBrowser } from '@/features/browser/api/browserApi';

import { updaterApi } from '../../api/updaterApi';
import { useUpdaterStore } from '../../store/updaterStore';
import type { Changelog, ReleaseInfo, UpdateStatus } from '../../types';
import { UpdateDialog } from '../UpdateDialog';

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
const mockDownload = vi.mocked(updaterApi.download);
const mockInstall = vi.mocked(updaterApi.installAndRestart);
const mockCheck = vi.mocked(updaterApi.check);
const mockOpenBrowser = vi.mocked(openInDefaultBrowser);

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
  totalVersions: 12,
  source: 'releases',
  releases: [
    {
      version: '1.0.13',
      pubDateUnix: null,
      entries: [
        { category: 'feature', text: 'new updater dialog' },
        { category: 'fix', text: 'crash on quit' },
      ],
    },
    {
      version: '1.0.12',
      pubDateUnix: null,
      entries: [{ category: 'improvement', text: 'faster git status' }],
    },
  ],
};

const availableInPlace: UpdateStatus = {
  kind: 'available',
  release,
  installMode: 'inPlace',
};

function renderDialog(status: UpdateStatus, onOpenChange = vi.fn()) {
  useUpdaterStore.setState({ status, skippedVersion: null });
  const utils = render(<UpdateDialog open onOpenChange={onOpenChange} />);
  return { ...utils, onOpenChange };
}

beforeEach(() => {
  mockChangelog.mockReset();
  mockDownload.mockReset();
  mockInstall.mockReset();
  mockCheck.mockReset();
  mockOpenBrowser.mockReset();
  mockChangelog.mockResolvedValue(changelog);
  mockDownload.mockResolvedValue({ kind: 'downloading', release, downloaded: 0, total: 100 });
  mockInstall.mockResolvedValue(undefined);
  mockCheck.mockResolvedValue({ kind: 'idle' });
  useUpdaterStore.setState({ status: { kind: 'idle' }, skippedVersion: null });
});

describe('UpdateDialog', () => {
  it('renders the header, summary line, grouped entries and version badges', async () => {
    renderDialog(availableInPlace);
    expect(screen.getByText('更新到 v1.0.13')).toBeInTheDocument();
    expect(screen.getByText('自 v1.0.12 以来的更新内容')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('12 个版本 · 显示最新 2 个, v1.0.12 – v1.0.13')).toBeInTheDocument();
    });
    expect(screen.getByText('新功能 1')).toBeInTheDocument();
    expect(screen.getByText('改进 1')).toBeInTheDocument();
    expect(screen.getByText('修复 1')).toBeInTheDocument();
    expect(screen.getByText('new updater dialog')).toBeInTheDocument();
    expect(screen.getByText('faster git status')).toBeInTheDocument();
    expect(screen.getByText('crash on quit')).toBeInTheDocument();
    expect(screen.getAllByText('v1.0.13').length).toBeGreaterThan(0);
    expect(screen.getAllByText('v1.0.12').length).toBeGreaterThan(0);
  });

  it('shows the latestNotes degradation notice', async () => {
    mockChangelog.mockResolvedValue({ ...changelog, source: 'latestNotes' });
    renderDialog(availableInPlace);
    await waitFor(() => {
      expect(screen.getByText('仅显示最新版本的更新内容')).toBeInTheDocument();
    });
  });

  it('shows the changelog error state with a release page fallback', async () => {
    mockChangelog.mockRejectedValue({ message: 'rate limited' });
    renderDialog(availableInPlace);
    await waitFor(() => {
      expect(screen.getByText('无法获取更新内容')).toBeInTheDocument();
    });
    expect(screen.getByText('rate limited')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: '打开发布页面' })[0]);
    expect(mockOpenBrowser).toHaveBeenCalledWith(release.releaseUrl);
  });

  it('downloads in place and skips/undoes skip for available updates', async () => {
    renderDialog(availableInPlace);
    fireEvent.click(screen.getByRole('button', { name: /下载并安装/ }));
    expect(mockDownload).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '跳过此版本' }));
    expect(useUpdaterStore.getState().skippedVersion).toBe('1.0.13');
    expect(screen.getByRole('button', { name: '撤销跳过' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '撤销跳过' }));
    expect(useUpdaterStore.getState().skippedVersion).toBeNull();
    expect(screen.getByRole('button', { name: '跳过此版本' })).toBeInTheDocument();
  });

  it('opens the release page for manual installs', () => {
    renderDialog({ kind: 'available', release, installMode: 'manual' });
    fireEvent.click(screen.getByRole('button', { name: '打开发布页面' }));
    expect(mockOpenBrowser).toHaveBeenCalledWith(release.releaseUrl);
  });

  it('renders progress and disables the primary button while downloading', () => {
    renderDialog({ kind: 'downloading', release, downloaded: 40_000_000, total: 100_000_000 });
    const progress = screen.getByRole('progressbar');
    expect(progress).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByText('40.0 MB / 100.0 MB')).toBeInTheDocument();
    const primary = screen.getByRole('button', { name: /下载中 40%/ });
    expect(primary).toBeDisabled();
  });

  it('restarts to update when ready', () => {
    renderDialog({ kind: 'ready', release });
    fireEvent.click(screen.getByRole('button', { name: /重启以更新/ }));
    expect(mockInstall).toHaveBeenCalledTimes(1);
  });

  it('shows an installing note with a disabled button', () => {
    renderDialog({ kind: 'installing' });
    expect(screen.getByText('正在安装更新')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /安装中…/ })).toBeDisabled();
  });

  it('retries a retryable failure', () => {
    renderDialog({ kind: 'failed', message: 'connection reset', retryable: true });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  it('does not offer retry for a non-retryable failure', () => {
    renderDialog({ kind: 'failed', message: 'signature mismatch', retryable: false });
    expect(screen.getByText('signature mismatch')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });

  it('closes via the later button and Escape', async () => {
    const { onOpenChange } = renderDialog(availableInPlace);
    fireEvent.click(screen.getByRole('button', { name: '稍后' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });
});
