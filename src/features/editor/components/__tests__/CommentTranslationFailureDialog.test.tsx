/**
 * 注释翻译失败详情对话框（R3.3）：
 * 展示上下文与逐条失败字段，支持复制全部/单条并反馈成功/失败。
 */
import { fireEvent, render, screen, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { flushMicrotasks } from '@/testing/async';

import type { CommentFailureDetail } from '../../comment/failureDetails';
import type { CommentTranslationDiagnosticReport } from '../../hooks/commentTranslationDiagnostics';
import CommentTranslationFailureDialog from '../CommentTranslationFailureDialog';

const mockPluginWriteText = vi.fn();
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: (...args: unknown[]) => mockPluginWriteText(...args),
  readText: vi.fn(),
}));

const VALIDATION_FAILURE: CommentFailureDetail = {
  address: 'a1',
  source: '// use {0}',
  kind: 'validation',
  reason: 'placeholder mismatch (lost {0})',
  rawResponse: '["用 {}"]',
  attempts: 2,
  groupKey: 3,
  fromLine: 3,
  toLine: 5,
};

const TRANSPORT_FAILURE: CommentFailureDetail = {
  address: 'a2',
  source: 'transport prose',
  kind: 'transport',
  reason: 'agent crashed',
  attempts: 1,
  groupKey: 7,
  fromLine: 7,
  toLine: 8,
  errorStack: 'Error: agent crashed\n    at run',
};

const REPORT: CommentTranslationDiagnosticReport = {
  timestamp: '2026-12-23T10:00:00.000Z',
  filePath: '/repo/src/a.ts',
  targetLanguage: 'ja',
  agentId: 'claude',
  modelId: 'sonnet',
  profile: 'comment-p1',
  failures: [VALIDATION_FAILURE, TRANSPORT_FAILURE],
};

const showToast = vi.fn();

function renderDialog(
  overrides: Partial<React.ComponentProps<typeof CommentTranslationFailureDialog>> = {},
) {
  return render(
    <CommentTranslationFailureDialog
      open={true}
      onOpenChange={vi.fn()}
      report={REPORT}
      {...overrides}
    />,
    { wrapper: createAppProviderWrapper(showToast) },
  );
}

beforeEach(() => {
  mockPluginWriteText.mockReset();
  showToast.mockReset();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CommentTranslationFailureDialog', () => {
  it('renders the run context and every failure field', () => {
    renderDialog();

    expect(screen.getByText('注释翻译失败详情')).toBeInTheDocument();
    expect(screen.getByText('/repo/src/a.ts')).toBeInTheDocument();
    expect(screen.getByText('ja')).toBeInTheDocument();
    expect(screen.getByText('claude')).toBeInTheDocument();
    expect(screen.getByText('sonnet')).toBeInTheDocument();
    expect(screen.getByText('comment-p1')).toBeInTheDocument();
    expect(screen.getByText('2026-12-23T10:00:00.000Z')).toBeInTheDocument();

    expect(screen.getByText('L3-5')).toBeInTheDocument();
    expect(screen.getByText('L7-8')).toBeInTheDocument();
    expect(screen.getByText('校验失败')).toBeInTheDocument();
    expect(screen.getByText('传输失败')).toBeInTheDocument();
    expect(screen.getByText('尝试 2 次')).toBeInTheDocument();
    expect(screen.getByText('尝试 1 次')).toBeInTheDocument();
    expect(screen.getByText('// use {0}')).toBeInTheDocument();
    expect(screen.getByText('["用 {}"]')).toBeInTheDocument();
    expect(screen.getByText(/placeholder mismatch/)).toBeInTheDocument();
    expect(screen.getByText('transport prose')).toBeInTheDocument();
    expect(screen.getByText(/原因：agent crashed/)).toBeInTheDocument();
    expect(screen.getByText(/Error: agent crashed/)).toBeInTheDocument();
  });

  it('copies the formatted report and shows success feedback', async () => {
    const navWrite = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
    // Use the shared hook fallback path (plugin unavailable in jsdom) → navigator.clipboard.
    mockPluginWriteText.mockRejectedValue(new Error('plugin unavailable'));
    renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '复制全部诊断' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(navWrite).toHaveBeenCalledTimes(1);
    const copied = navWrite.mock.calls[0]?.[0] as string;
    expect(copied).toContain('/repo/src/a.ts');
    expect(copied).toContain('"attempts": 2');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('已复制')).toBeInTheDocument();
  });

  it('copies a single failure as a focused report', async () => {
    const navWrite = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
    mockPluginWriteText.mockRejectedValue(new Error('plugin unavailable'));
    renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '复制第 1 条诊断' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(navWrite).toHaveBeenCalledTimes(1);
    const copied = navWrite.mock.calls[0]?.[0] as string;
    expect(copied).toContain('// use {0}');
    expect(copied).not.toContain('transport prose');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('已复制')).toBeInTheDocument();
  });

  it('shows failure feedback when both clipboard paths fail', async () => {
    mockPluginWriteText.mockRejectedValue(new Error('plugin denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('browser denied')) },
    });
    renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '复制全部诊断' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('复制失败')).toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith('Failed to copy diagnostics to clipboard', 'error');
  });

  it('closes through the footer button', () => {
    const onOpenChange = vi.fn();
    renderDialog({ onOpenChange });

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('renders nothing when closed', () => {
    renderDialog({ open: false });
    expect(screen.queryByText('注释翻译失败详情')).not.toBeInTheDocument();
  });
});
