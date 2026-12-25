import { fireEvent, render, screen, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';

import { useTranslationStore } from '../../translation/store';
import TranslationView from '../TranslationView';

// ── mock 基础设施 ────────────────────────────────────────────────────────
interface PendingRun {
  args: { req: { prompt: string }; runId: string };
  resolve: (value: string) => void;
  reject: (reason: unknown) => void;
}
const invokeCalls: Array<{ cmd: string; args: unknown }> = [];
const pendingRuns: PendingRun[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    invokeCalls.push({ cmd, args });
    if (cmd === 'translation_run_once') {
      return new Promise<string>((resolve, reject) => {
        pendingRuns.push({
          args: args as PendingRun['args'],
          resolve,
          reject,
        });
      });
    }
    if (cmd === 'translation_cancel') return undefined;
    if (cmd === 'list_agent_models') return [];
    return undefined;
  }),
}));

vi.mock('@/shared/contexts', () => ({
  useEditorContext: () => ({
    agents: [{ id: 'opencode', name: 'OpenCode', enabled: true, icon: '' }],
  }),
}));

vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({ config: {} }),
}));

const params = {
  filePath: 'README.md',
  content: 'Hello world.\n\nSecond paragraph.',
  projectId: 'p1',
  enabled: true,
};

const renderView = () => render(<TranslationView {...params} />);

beforeEach(() => {
  invokeCalls.length = 0;
  pendingRuns.length = 0;
  useTranslationStore.getState().clear('p1:README.md');
});

afterEach(() => {
  useTranslationStore.getState().clear('p1:README.md');
  vi.clearAllMocks();
});

describe('TranslationView — AI 译文视图', () => {
  it('进入视图不自动翻译；点击 Translate 后发起一次性请求并回填完整译文', async () => {
    renderView();

    // 选择阶段：不发翻译请求，正文显示原文
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByRole('button', { name: 'Translate' })).toBeInTheDocument();
    expect(invokeCalls.some((c) => c.cmd === 'translation_run_once')).toBe(false);
    expect(screen.getByText('Hello world.')).toBeInTheDocument();

    // 点击 Translate → 发起一次性 run
    fireEvent.click(screen.getByRole('button', { name: 'Translate' }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(pendingRuns).toHaveLength(1);
    const req = pendingRuns[0].args.req;
    expect(req.prompt).toContain('[0] Hello world.');
    expect(req.prompt).toContain('[1] Second paragraph.');
    expect(pendingRuns[0].args.runId).toBeTruthy();
    // 不再走旧的事件流通道
    expect(invokeCalls.some((c) => c.cmd === 'translation_stream')).toBe(false);

    pendingRuns[0].resolve('["你好", "世界"]');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getAllByText('你好').length).toBeGreaterThan(0);
    expect(screen.getAllByText('世界').length).toBeGreaterThan(0);
    // 原文 + 译文都在（双语对照）
    expect(screen.getByText('Hello world.')).toBeInTheDocument();
    // 完成后出现重新翻译入口
    expect(screen.getByRole('button', { name: '重新翻译' })).toBeInTheDocument();
  });

  it('run 失败 → 段落标记失败并出现重试按钮，点击后重发翻译并恢复', async () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Translate' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(pendingRuns).toHaveLength(1);
    pendingRuns[0].reject(new Error('boom'));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getAllByRole('button', { name: /^Retry b/ }).length).toBe(2);

    fireEvent.click(screen.getAllByRole('button', { name: /^Retry b/ })[0]);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(pendingRuns).toHaveLength(2);
    expect(invokeCalls.filter((c) => c.cmd === 'translation_run_once')).toHaveLength(2);

    pendingRuns[1].resolve('["再次你好", "再次世界"]');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getAllByText('再次你好').length).toBeGreaterThan(0);
  });

  it('running 时显示停止按钮，停止会按 runId 调用 translation_cancel', async () => {
    // 在途 run 的 abort 由 200ms setInterval 轮询 signal.aborted：接管时钟推进它。
    vi.useFakeTimers();
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Translate' }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(pendingRuns).toHaveLength(1);
    expect(screen.getByRole('button', { name: '停止翻译' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '停止翻译' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    const cancel = invokeCalls.find((c) => c.cmd === 'translation_cancel');
    expect(cancel).toBeDefined();
    expect((cancel?.args as { runId: string }).runId).toBe(pendingRuns[0].args.runId);
  });
});
