// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiDispatchTarget } from '../../selection-ai/dispatchTarget';
import SelectionToolbar, { COPIED_FEEDBACK_MS } from '../SelectionToolbar';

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
};

function renderToolbar(patch: Partial<typeof baseProps> = {}) {
  const props = { ...baseProps, ...patch };
  const utils = render(<SelectionToolbar {...props} />);
  return { props, ...utils };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SelectionToolbar — 胶囊 ⇄ 面板', () => {
  it('收起态渲染胶囊（Ask AI / Copy / Close）', () => {
    renderToolbar();

    expect(screen.getByRole('button', { name: /Ask AI/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('点击 Ask AI → 请求展开面板', () => {
    const { props } = renderToolbar();

    fireEvent.click(screen.getByRole('button', { name: /Ask AI/ }));

    expect(props.onOpenPanel).toHaveBeenCalledTimes(1);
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
  it(`复制反馈在 ${COPIED_FEEDBACK_MS}ms 后还原`, async () => {
    renderToolbar();

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Copy' }, { timeout: COPIED_FEEDBACK_MS * 2 }),
    ).toBeInTheDocument();
  });
});
