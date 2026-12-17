/**
 * 打字路径（T3 续）：completion 源的每键开销收口。
 *
 * - 自动触发（非 explicit）走 120ms 去抖：连续打字只发一次 `textDocument/completion`，
 *   被取代的旧调用以 null 收尾（CM autocomplete 忽略 stale 结果）。
 * - explicit（Ctrl+Space）立即发，不等去抖。
 * - 选项后处理不再为每个候选构建被丢弃的 DOM 节点（`buildListItem` 的 moduleNode 在
 *   响应循环里从没被消费；真正的节点由 addToOptions.render 懒构建）。
 */
const { serverCompletionSourceMock } = vi.hoisted(() => ({
  serverCompletionSourceMock: vi.fn(),
}));
vi.mock('@codemirror/lsp-client', () => ({
  serverCompletionSource: serverCompletionSourceMock,
  LSPPlugin: { get: vi.fn(() => null) },
}));
vi.mock('@codemirror/view', () => ({
  ViewPlugin: { define: () => ({}), fromClass: () => ({}) },
  EditorView: {
    theme: (spec: unknown) => ({ type: 'theme', spec }),
    baseTheme: (spec: unknown) => ({ type: 'baseTheme', spec }),
  },
  tooltips: (config: unknown) => ({ type: 'tooltips', config }),
}));
vi.mock('@codemirror/autocomplete', () => ({
  autocompletion: (config: unknown) => ({ type: 'autocompletion', config }),
  snippet: vi.fn(),
}));

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMPLETION_DEBOUNCE_MS, createThemedCompletionSource } from '../lspCompletionInfoRenderer';

function resultWith(options: unknown[]) {
  return { options, from: 0, to: 3, validFor: /^\w*$/ };
}

beforeEach(() => {
  vi.useFakeTimers();
  serverCompletionSourceMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createThemedCompletionSource — 打字去抖', () => {
  it('连续自动触发只发一次底层请求（被取代的旧调用以 null 收尾）', async () => {
    serverCompletionSourceMock.mockResolvedValue(resultWith([{ label: 'foo' }]));
    const view = {};
    const ctx = { view, explicit: false, state: {} } as never;

    const first = createThemedCompletionSource(ctx);
    vi.advanceTimersByTime(COMPLETION_DEBOUNCE_MS - 40);
    const second = createThemedCompletionSource(ctx);

    await expect(first).resolves.toBeNull();
    expect(serverCompletionSourceMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(COMPLETION_DEBOUNCE_MS);
    const secondResult = await second;

    expect(serverCompletionSourceMock).toHaveBeenCalledTimes(1);
    expect(secondResult).not.toBeNull();
  });

  it('explicit（Ctrl+Space）立即发，不等去抖', async () => {
    serverCompletionSourceMock.mockResolvedValue(resultWith([{ label: 'bar' }]));
    const ctx = { view: {}, explicit: true, state: {} } as never;

    const promise = createThemedCompletionSource(ctx);
    await vi.advanceTimersByTimeAsync(0);

    expect(serverCompletionSourceMock).toHaveBeenCalledTimes(1);
    await expect(promise).resolves.not.toBeNull();
  });

  it('后处理选项时不再为每个候选项创建 DOM 节点', async () => {
    serverCompletionSourceMock.mockResolvedValue(
      resultWith([
        { label: 'read', detail: 'std::fs::read', type: 'function' },
        { label: 'File', detail: 'std::fs::File', type: 'class' },
      ]),
    );
    const createElement = vi.spyOn(document, 'createElement');

    const result = await createThemedCompletionSource({
      view: {},
      explicit: true,
      state: {},
    } as never);

    expect(result).not.toBeNull();
    expect(createElement).not.toHaveBeenCalled();
    const options = (result as { options: Array<{ type?: string; detail?: string }> }).options;
    expect(options[0].type).toBe('function');
    expect(options[0].detail).toBe('std::fs::read');
  });
});
