// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiDispatchTarget } from '../../selection-ai/dispatchTarget';
import { SELECTION_TRANSLATE_LABEL } from '../selection-ai/SelectionTranslateButton';
import SelectionToolbar, {
  COPIED_FEEDBACK_MS,
  SELECTION_TOOLBAR_SHOW_DELAY_MS,
  type SelectionToolbarProps,
} from '../SelectionToolbar';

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

const baseProps = {
  visible: true,
  top: 0,
  left: 0,
  selectionLabel: 'src/a.ts:1-2',
  panelOpen: false,
  targets,
  defaultTarget: targets[1],
  defaultAutoSend: true,
  labelOf,
  onOpenPanel: vi.fn(),
  onCollapsePanel: vi.fn(),
  onClose: vi.fn(),
  onRequestEditorFocus: vi.fn(),
  onCopySelection: vi.fn(),
  onAsk: vi.fn(async () => ({ ok: true })),
  onQuickAction: vi.fn(async () => ({ ok: true })),
  onTranslateSelection: vi.fn(async () => ({ ok: true })),
  canTranslateSelection: false,
};

function renderToolbar(patch: Partial<SelectionToolbarProps> = {}) {
  const props: SelectionToolbarProps = { ...baseProps, ...patch };
  const utils = render(<SelectionToolbar {...props} />);
  return { props, ...utils };
}

/** 推进超过胶囊展示延迟（调用前须已启用 fake timers）。 */
function settleCapsule(): void {
  act(() => {
    vi.advanceTimersByTime(SELECTION_TOOLBAR_SHOW_DELAY_MS);
  });
}

/** 编辑器岛矩形（左 100、上 50、720x400）的伪容器，rect 恒定。 */
function makeContainer(): HTMLDivElement {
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
  return container;
}

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
}

/** jsdom 无布局：按谓词给元素注入 clientWidth/clientHeight（其余为 0）。 */
function stubClientSize(
  predicate: (el: HTMLElement) => boolean,
  size: { width: number; height: number },
): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return predicate(this) ? size.width : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return predicate(this) ? size.height : 0;
    },
  });
}

afterEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 0,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 0,
  });
  setViewport(1024, 768);
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SelectionToolbar — 胶囊 ⇄ 面板', () => {
  it('收起态渲染胶囊（Ask AI / Copy / Close）', () => {
    vi.useFakeTimers();
    renderToolbar();
    settleCapsule();

    expect(screen.getByRole('button', { name: /Ask AI/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('点击 Ask AI → 请求展开面板', () => {
    vi.useFakeTimers();
    const { props } = renderToolbar();
    settleCapsule();

    fireEvent.click(screen.getByRole('button', { name: /Ask AI/ }));

    expect(props.onOpenPanel).toHaveBeenCalledTimes(1);
  });

  it('胶囊夹紧在边界容器内（不压状态栏/其它面板）', () => {
    vi.useFakeTimers();
    setViewport(1200, 800);
    stubClientSize(() => true, { width: 180, height: 36 });
    const container = makeContainer();
    try {
      renderToolbar({ top: 440, left: 700, containerRef: { current: container } });
      settleCapsule();

      // 岛下界 450 => top 450-36-4=410；岛右界 820 => left 820-180-4=636
      expect(screen.getByTestId('selection-toolbar-capsule')).toHaveStyle({
        top: '410px',
        left: '636px',
      });
    } finally {
      container.remove();
    }
  });

  it('展开面板同样夹紧在边界容器内', () => {
    setViewport(1200, 800);
    stubClientSize((el) => el.getAttribute('aria-label') === 'Ask AI', { width: 420, height: 300 });
    const container = makeContainer();
    try {
      renderToolbar({
        panelOpen: true,
        top: 400,
        left: 600,
        containerRef: { current: container },
      });

      expect(screen.getByRole('dialog')).toHaveStyle({ top: '146px', left: '396px' });
    } finally {
      container.remove();
    }
  });

  it('展开态渲染面板（不渲染胶囊）', () => {
    renderToolbar({ panelOpen: true });

    expect(screen.getByLabelText('Question')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ask AI/ })).not.toBeInTheDocument();
  });

  it('Esc：面板开 → 收起为胶囊；胶囊态 → 关闭工具栏', () => {
    const { props: openProps, unmount: unmountOpen } = renderToolbar({ panelOpen: true });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(openProps.onCollapsePanel).toHaveBeenCalledTimes(1);
    expect(openProps.onRequestEditorFocus).toHaveBeenCalledTimes(1);

    unmountOpen();

    // 每次渲染用独立 mock：baseProps 是模块级对象，复用会让次数累加。
    const focusAfterClose = vi.fn();
    const { props: collapsedProps } = renderToolbar({
      panelOpen: false,
      onRequestEditorFocus: focusAfterClose,
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(collapsedProps.onClose).toHaveBeenCalledTimes(1);
    expect(focusAfterClose).toHaveBeenCalledTimes(1);
  });

  it('面板内 Esc 只降一级：面板 preventDefault 后文档级监听让路', () => {
    const { props } = renderToolbar({ panelOpen: true });

    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Escape' });

    expect(props.onCollapsePanel).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onRequestEditorFocus).toHaveBeenCalledTimes(1);
  });

  it('焦点在其它输入控件（Chat / 搜索框）时 Esc 让路，不关工具栏', () => {
    const { props } = renderToolbar();
    const input = document.createElement('textarea');
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(props.onClose).not.toHaveBeenCalled();
      expect(props.onCollapsePanel).not.toHaveBeenCalled();
    } finally {
      input.remove();
    }
  });

  it('焦点在代码编辑器（.cm-editor）内时 Esc 仍生效（收起后第二级）', () => {
    const { props } = renderToolbar();
    const editor = document.createElement('div');
    editor.className = 'cm-editor';
    const content = document.createElement('div');
    editor.appendChild(content);
    document.body.appendChild(editor);
    try {
      fireEvent.keyDown(content, { key: 'Escape' });
      expect(props.onClose).toHaveBeenCalledTimes(1);
    } finally {
      editor.remove();
    }
  });

  it('其它消费者已 preventDefault 的 Esc 不被抢（defaultPrevented 让路）', () => {
    const swallow = (e: KeyboardEvent) => {
      if (e.key === 'Escape') e.preventDefault();
    };
    document.addEventListener('keydown', swallow, true);
    try {
      const { props } = renderToolbar({ panelOpen: false });

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(props.onClose).not.toHaveBeenCalled();
      expect(props.onCollapsePanel).not.toHaveBeenCalled();
      expect(props.onRequestEditorFocus).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', swallow, true);
    }
  });

  it('不可见时不渲染任何内容、也不监听 Esc', () => {
    const { props } = renderToolbar({ visible: false });

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  /**
   * Copy 的瞬时反馈时长必须来自导出常量（component-guidelines 的阈值导出要求）：
   * 该常量同时约束实现与测试断言，散成字面量时改值会漏改一处。
   */
  it(`复制反馈在 ${COPIED_FEEDBACK_MS}ms 后还原`, () => {
    vi.useFakeTimers();
    renderToolbar();
    settleCapsule();

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(COPIED_FEEDBACK_MS * 2);
    });
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });

  it('胶囊延迟出现：选完停稳才渲染，延迟内选区变化重置计时', () => {
    vi.useFakeTimers();
    const { props, rerender } = renderToolbar();

    // 刚选中（含单字选区）立即不出现 —— 用户还没「选完」。
    expect(screen.queryByRole('button', { name: /Ask AI/ })).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(SELECTION_TOOLBAR_SHOW_DELAY_MS - 100);
    });
    expect(screen.queryByRole('button', { name: /Ask AI/ })).not.toBeInTheDocument();

    // 选区还在调整（锚点变化）→ 计时重置，再等同样时长仍不出现。
    rerender(<SelectionToolbar {...props} top={80} left={60} />);
    act(() => {
      vi.advanceTimersByTime(SELECTION_TOOLBAR_SHOW_DELAY_MS - 100);
    });
    expect(screen.queryByRole('button', { name: /Ask AI/ })).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByRole('button', { name: /Ask AI/ })).toBeInTheDocument();
  });

  it('已显示后选区变化不再延迟（通知性跟随）', () => {
    vi.useFakeTimers();
    const { props, rerender } = renderToolbar();
    settleCapsule();
    expect(screen.getByRole('button', { name: /Ask AI/ })).toBeInTheDocument();

    rerender(<SelectionToolbar {...props} top={80} left={60} />);

    expect(screen.getByRole('button', { name: /Ask AI/ })).toBeInTheDocument();
    expect(screen.getByTestId('selection-toolbar-capsule')).toHaveStyle({
      top: '80px',
      left: '60px',
    });
  });

  it('面板打开立即出现，不走胶囊延迟（⌘K 意图明确）', () => {
    vi.useFakeTimers();
    renderToolbar({ panelOpen: true });

    expect(screen.getByLabelText('Question')).toBeInTheDocument();
  });
});

describe('SelectionToolbar — 选区注释翻译入口透传', () => {
  it('canTranslateSelection 透传到胶囊，点击转发 onTranslateSelection', () => {
    vi.useFakeTimers();
    const { props } = renderToolbar({ canTranslateSelection: true });
    settleCapsule();

    fireEvent.click(screen.getByRole('button', { name: SELECTION_TRANSLATE_LABEL }));

    expect(props.onTranslateSelection).toHaveBeenCalledTimes(1);
  });

  it('canTranslateSelection 透传到面板，点击转发 onTranslateSelection', () => {
    const { props } = renderToolbar({ panelOpen: true, canTranslateSelection: true });

    fireEvent.click(screen.getByRole('button', { name: SELECTION_TRANSLATE_LABEL }));

    expect(props.onTranslateSelection).toHaveBeenCalledTimes(1);
  });

  it('canTranslateSelection=false 时胶囊与面板都不渲染翻译按钮', () => {
    vi.useFakeTimers();
    const { unmount } = renderToolbar({ canTranslateSelection: false });
    settleCapsule();
    expect(
      screen.queryByRole('button', { name: SELECTION_TRANSLATE_LABEL }),
    ).not.toBeInTheDocument();
    unmount();

    renderToolbar({ panelOpen: true, canTranslateSelection: false });
    expect(
      screen.queryByRole('button', { name: SELECTION_TRANSLATE_LABEL }),
    ).not.toBeInTheDocument();
  });
});
