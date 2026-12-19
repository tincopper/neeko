/**
 * 打字路径（T3 续）：completion 源的每键开销收口。
 *
 * - 补全源自身不再延迟：延迟由 CM autocomplete 的 `activateOnTypingDelay` 统一承担
 *   （延迟后会用**当时**的文档重新构造 `CompletionContext`，坐标基准才一致）。
 * - 源内自持定时器延迟会让 context 快照滞后于真正发请求时的文档，服务器按新文本
 *   返回 range、结果却按旧文本换算 → `Position N is out of range for changeset`。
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

import { createThemedCompletionSource } from '../lspCompletionInfoRenderer';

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

describe('createThemedCompletionSource — 打字路径', () => {
  it('自动触发不延迟：立即委托底层源（延迟交给 autocompletion 的 activateOnTypingDelay）', async () => {
    serverCompletionSourceMock.mockResolvedValue(resultWith([{ label: 'foo' }]));
    const context = { view: {}, explicit: false, state: {} } as never;

    const resultPromise = createThemedCompletionSource(context);

    // 不推进定时器也必须在调用栈内到达底层源（否则 context 会滞后于当前文档）。
    expect(serverCompletionSourceMock).toHaveBeenCalledTimes(1);
    await expect(resultPromise).resolves.not.toBeNull();
  });

  it('explicit（Ctrl+Space）同样立即委托底层源', async () => {
    serverCompletionSourceMock.mockResolvedValue(resultWith([{ label: 'bar' }]));
    const context = { view: {}, explicit: true, state: {} } as never;

    const promise = createThemedCompletionSource(context);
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
