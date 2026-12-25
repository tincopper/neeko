// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/shared/store/agentStore';
import type { AgentConfig } from '@/shared/types/agent';
import { flushMicrotasks } from '@/testing/async';

import type { AiDispatchTarget } from '../../../selection-ai/dispatchTarget';
import SelectionAiPanel from '../SelectionAiPanel';
import { SELECTION_TRANSLATE_LABEL } from '../SelectionTranslateButton';
import type { SelectionAiResult } from '../types';

const listAgentModels = vi.fn();
vi.mock('@/features/agent/api/agentApi', () => ({
  listAgentModels: (...args: unknown[]) => listAgentModels(...args),
}));

const CHAT_AGENT: AgentConfig = {
  id: 'claude',
  name: 'Claude',
  enabled: true,
  command: 'claude',
  args: [],
  env: {},
  chat: { args: ['acp'] },
};

const targets: AiDispatchTarget[] = [
  { kind: 'cli-terminal', tabId: 't1' },
  { kind: 'chat-tab', tabId: 'c1' },
  { kind: 'new-chat', agentId: '', modelId: null },
  { kind: 'new-cli', agentId: '' },
];

const labelOf = (t: AiDispatchTarget) =>
  t.kind === 'new-chat'
    ? 'New Chat'
    : t.kind === 'new-cli'
      ? 'New Terminal'
      : t.kind === 'chat-tab'
        ? 'Open Chat'
        : 'Open Terminal';

const ok: SelectionAiResult = { ok: true };

function setup(overrides: Partial<React.ComponentProps<typeof SelectionAiPanel>> = {}) {
  const props: React.ComponentProps<typeof SelectionAiPanel> = {
    top: 0,
    left: 0,
    selectionLabel: 'src/a.ts:12-30',
    targets,
    defaultTarget: { kind: 'chat-tab', tabId: 'c1' },
    defaultAutoSend: true,
    labelOf,
    onAsk: vi.fn(async () => ok),
    onQuickAction: vi.fn(async () => ok),
    onTranslateSelection: vi.fn(async () => ok),
    canTranslateSelection: false,
    onCollapse: vi.fn(),
    onClose: vi.fn(),
    onCopySelection: vi.fn(),
    ...overrides,
  };
  const utils = render(<SelectionAiPanel {...props} />);
  return { props, ...utils };
}

beforeEach(() => {
  listAgentModels.mockReset();
  listAgentModels.mockResolvedValue({ kind: 'available', models: [{ id: 'm1', name: 'M1' }] });
  useAgentStore.setState({ agents: [CHAT_AGENT], loading: false });
});

describe('SelectionAiPanel — 结构', () => {
  it('显示选区位置标签、快捷动作与输入框', () => {
    setup();

    expect(screen.getByText('src/a.ts:12-30')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Explain' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fix' })).toBeInTheDocument();
    expect(screen.getByLabelText('Question')).toBeInTheDocument();
  });

  it('打开时焦点进入输入框', () => {
    setup();

    expect(screen.getByLabelText('Question')).toHaveFocus();
  });

  it('空输入时发送按钮禁用', () => {
    setup();

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
});

describe('SelectionAiPanel — 键盘', () => {
  it('⌘↵ / Ctrl↵ 发送问题到当前目标', async () => {
    const { props } = setup();

    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'why is this?' } });
    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', metaKey: true });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onAsk).toHaveBeenCalledWith(
      { kind: 'chat-tab', tabId: 'c1' },
      'why is this?',
      true,
    );
  });

  it('输入为空时 ⌘↵ 不发送', () => {
    const { props } = setup();

    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', ctrlKey: true });

    expect(props.onAsk).not.toHaveBeenCalled();
  });

  it('Esc 先收起为胶囊（保留选区）', () => {
    const { props } = setup();

    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Escape' });

    expect(props.onCollapse).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe('SelectionAiPanel — 快捷动作', () => {
  it.each(['Explain', 'Review', 'Fix'] as const)('%s 直接派发到当前目标', async (name) => {
    const { props } = setup();

    fireEvent.click(screen.getByRole('button', { name }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onQuickAction).toHaveBeenCalledWith(
      name.toLowerCase(),
      { kind: 'chat-tab', tabId: 'c1' },
      true,
    );
  });
});

describe('SelectionAiPanel — 选区注释翻译入口', () => {
  it('canTranslateSelection=false 时不渲染翻译按钮', () => {
    setup({ canTranslateSelection: false });

    expect(
      screen.queryByRole('button', { name: SELECTION_TRANSLATE_LABEL }),
    ).not.toBeInTheDocument();
  });

  it('canTranslateSelection=true 时渲染并点击调用 onTranslateSelection', async () => {
    const { props } = setup({ canTranslateSelection: true });

    fireEvent.click(screen.getByRole('button', { name: SELECTION_TRANSLATE_LABEL }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onTranslateSelection).toHaveBeenCalledTimes(1);
    expect(props.onQuickAction).not.toHaveBeenCalled();
    expect(props.onAsk).not.toHaveBeenCalled();
  });

  it('翻译进行中按钮禁用（防重复点击）', async () => {
    let release: ((value: SelectionAiResult) => void) | undefined;
    const { props } = setup({
      canTranslateSelection: true,
      onTranslateSelection: vi.fn(
        () =>
          new Promise<SelectionAiResult>((resolve) => {
            release = resolve;
          }),
      ),
    });
    const button = screen.getByRole('button', { name: SELECTION_TRANSLATE_LABEL });

    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(props.onTranslateSelection).toHaveBeenCalledTimes(1);

    await act(async () => {
      release?.({ ok: true });
    });
    expect(button).toBeEnabled();
  });

  it('翻译失败 → 面板内联显示错误且不收起', async () => {
    const { props } = setup({
      canTranslateSelection: true,
      onTranslateSelection: vi.fn(async () => ({ ok: false, error: '当前没有选中代码' })),
    });

    fireEvent.click(screen.getByRole('button', { name: SELECTION_TRANSLATE_LABEL }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('当前没有选中代码');
    expect(props.onCollapse).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe('SelectionAiPanel — 目标相关控件', () => {
  it('Chat 目标显示自动发送开关；CLI 目标不显示', () => {
    const chat = setup();
    expect(screen.getByRole('switch', { name: 'Auto send' })).toBeInTheDocument();
    chat.unmount();

    setup({ defaultTarget: { kind: 'cli-terminal', tabId: 't1' } });
    expect(screen.queryByRole('switch', { name: 'Auto send' })).not.toBeInTheDocument();
  });

  it('自动发送开关变化会用于派发', async () => {
    const { props } = setup();

    fireEvent.click(screen.getByRole('switch', { name: 'Auto send' }));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'hi' } });
    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', metaKey: true });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onAsk).toHaveBeenCalledWith({ kind: 'chat-tab', tabId: 'c1' }, 'hi', false);
  });
});

/** 伪造视口尺寸（jsdom 默认 1024×768），用后由 restoreLayoutStubs 还原。 */
function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
}

/**
 * jsdom 无布局：给面板元素（`aria-label="Ask AI"`）注入可控的 clientWidth/clientHeight，
 * 其余元素仍为 0。getter 读 `size` 对象引用，测试可改高模拟输入增高后的真实尺寸。
 */
function stubPanelSize(size: { width: number; height: number }): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('aria-label') === 'Ask AI' ? size.width : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('aria-label') === 'Ask AI' ? size.height : 0;
    },
  });
}

function restoreLayoutStubs(): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 0 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 0,
  });
  setViewport(1024, 768);
}

/** 可捕获回调的 ResizeObserver（setup.ts 的全局替身是 no-op，不保存回调）。 */
class RecordingObserver {
  static callbacks: ResizeObserverCallback[] = [];
  constructor(callback: ResizeObserverCallback) {
    RecordingObserver.callbacks.push(callback);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe('SelectionAiPanel — 失败可见', () => {
  it('派发失败 → 面板内联显示错误且不收起', async () => {
    const { props } = setup({ onAsk: vi.fn(async () => ({ ok: false, error: 'agent 未配置' })) });

    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'q' } });
    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', metaKey: true });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('agent 未配置');
    expect(props.onCollapse).not.toHaveBeenCalled();
  });
});

describe('SelectionAiPanel — 视口碰撞检测', () => {
  afterEach(() => {
    restoreLayoutStubs();
    RecordingObserver.callbacks = [];
    vi.unstubAllGlobals();
  });

  it('放得下时保持锚点位置不变', () => {
    setViewport(1200, 800);
    stubPanelSize({ width: 420, height: 300 });
    setup({ top: 100, left: 100 });

    expect(screen.getByRole('dialog')).toHaveStyle({ top: '100px', left: '100px' });
  });

  it('底部溢出时上移到视口底边内（底边留白 4px，与 git log 右键菜单同一规则）', () => {
    setViewport(1200, 800);
    stubPanelSize({ width: 420, height: 300 });
    setup({ top: 700, left: 100 });

    expect(screen.getByRole('dialog')).toHaveStyle({ top: '496px', left: '100px' });
  });

  it('右侧溢出时左移到视口右边内', () => {
    setViewport(1200, 800);
    stubPanelSize({ width: 420, height: 300 });
    setup({ top: 100, left: 1000 });

    expect(screen.getByRole('dialog')).toHaveStyle({ top: '100px', left: '776px' });
  });

  it('面板增高（输入变长/错误条出现）后重新夹紧，不再溢出底边', () => {
    setViewport(1200, 800);
    const size = { width: 420, height: 300 };
    stubPanelSize(size);
    vi.stubGlobal('ResizeObserver', RecordingObserver);
    setup({ top: 700, left: 100 });
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '496px' });

    // 输入增高后浏览器以 ResizeObserver 回调新尺寸 → 面板须按新高重新夹紧（800-500-4）。
    size.height = 500;
    act(() => {
      for (const cb of RecordingObserver.callbacks) {
        cb([] as unknown as ResizeObserverEntry[], {} as unknown as ResizeObserver);
      }
    });

    expect(screen.getByRole('dialog')).toHaveStyle({ top: '296px' });
  });

  it('有边界容器时夹在容器内（不压状态栏/其它面板），限高按容器高', () => {
    setViewport(1200, 800);
    stubPanelSize({ width: 420, height: 300 });
    // 编辑器岛矩形：左 100、上 50、右 820、下 450（窗口 1200x800 本可放下锚点处）。
    const container = document.createElement('div');
    container.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 50,
        right: 820,
        bottom: 450,
        width: 720,
        height: 400,
        x: 100,
        y: 50,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(container);
    try {
      setup({ top: 400, left: 600, containerRef: { current: container } });

      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveStyle({ top: '146px', left: '396px' });
      expect(dialog).toHaveStyle({ maxHeight: '392px' });
    } finally {
      container.remove();
    }
  });

  it('面板高于视口时贴视口上边并限高滚动，不溢出', () => {
    setViewport(1200, 800);
    stubPanelSize({ width: 420, height: 900 });
    setup({ top: 100, left: 100 });

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveStyle({ top: '4px' });
    expect(dialog).toHaveStyle({ maxHeight: 'calc(100vh - 8px)' });
  });
});
