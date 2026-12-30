// @vitest-environment node
import { listen } from '@tauri-apps/api/event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cancelTranslationRun, runTranslationOnce } from '../../api/translationApi';
import { createTauriTurn } from '../tauriTurn';

vi.mock('../../api/translationApi', () => ({
  runTranslationOnce: vi.fn(),
  cancelTranslationRun: vi.fn(),
}));

const runMock = vi.mocked(runTranslationOnce);
const cancelMock = vi.mocked(cancelTranslationRun);

function makeTurn() {
  return createTauriTurn({ agentId: 'claude-code', projectId: 'p1' });
}

beforeEach(() => {
  runMock.mockReset();
  cancelMock.mockReset();
  cancelMock.mockResolvedValue(undefined);
  vi.mocked(listen).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createTauriTurn — 无会话一次性执行', () => {
  it('直接返回完整文本且不订阅任何事件', async () => {
    runMock.mockResolvedValue('["你好"]');
    vi.useFakeTimers();

    const text = await makeTurn().run('prompt', { aborted: false });

    expect(text).toBe('["你好"]');
    expect(runMock).toHaveBeenCalledTimes(1);
    const [req, runId] = runMock.mock.calls[0];
    expect(req).toEqual({ agentId: 'claude-code', projectId: 'p1', prompt: 'prompt' });
    expect(typeof runId).toBe('string');
    expect(runId.length).toBeGreaterThan(0);
    expect(vi.mocked(listen)).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('signal.aborted 时调用 translation_cancel(runId) 并 reject', async () => {
    vi.useFakeTimers();
    let capturedRunId = '';
    runMock.mockImplementation((_req, runId) => {
      capturedRunId = runId;
      return new Promise<string>(() => {});
    });
    const signal = { aborted: false };
    const promise = makeTurn().run('prompt', signal);
    const captured = promise.then(
      () => null,
      (error: unknown) => error,
    );

    signal.aborted = true;
    await vi.advanceTimersByTimeAsync(200);
    const error = await captured;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('translation aborted');
    expect(cancelMock).toHaveBeenCalledWith(capturedRunId);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('已 aborted 的 signal 直接 reject 且不发请求', async () => {
    await expect(makeTurn().run('prompt', { aborted: true })).rejects.toThrow(
      'translation aborted',
    );
    expect(runMock).not.toHaveBeenCalled();
  });

  it('后端失败原样 reject 并回调 onError，定时器被清理', async () => {
    vi.useFakeTimers();
    runMock.mockRejectedValue(new Error('boom'));
    const onError = vi.fn();
    const turn = createTauriTurn({ agentId: 'claude-code', projectId: 'p1', onError });

    await expect(turn.run('prompt', { aborted: false })).rejects.toThrow('boom');
    expect(onError).toHaveBeenCalledWith('boom');
    expect(cancelMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('透传 modelId 到请求体', async () => {
    runMock.mockResolvedValue('[]');
    const turn = createTauriTurn({ agentId: 'codex', projectId: 'p1', modelId: 'gpt-5' });
    await turn.run('prompt', { aborted: false });
    expect(runMock.mock.calls[0][0]).toEqual({
      agentId: 'codex',
      projectId: 'p1',
      prompt: 'prompt',
      modelId: 'gpt-5',
    });
  });
});
