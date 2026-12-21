import { act, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import ChatComposer from '../ChatComposer';

/**
 * 运行中的发送入口 —— `multi_turn` 能力位是**唯一**门控判据。
 *
 * 旧的 `streaming ? Stop : Send` 二分支把提交入口整个藏起来，于是 Enter 仍然调用
 * `submitComposer` 却没有任何可见出口：文字被清掉、请求没发出（静默丢失）。
 * 现在运行中同时保留 Stop 与 Queue，能力位 false / 未知时后者**禁用并说明原因**
 * （fail-closed：不建假队列、不假装支持）。
 */

function renderComposer(params: { streaming: boolean; multiTurn: boolean }) {
  let editor: Editor | null = null;
  render(
    <ChatComposer
      streaming={params.streaming}
      multiTurn={params.multiTurn}
      chatAgents={[{ id: 'a', name: 'Agent', icon: null }]}
      models={[]}
      selectedModel={null}
      selectedAgent={{ id: 'a', name: 'Agent', icon: null }}
      contextWindow={null}
      tabKey="k"
      tabId="t"
      sources={[]}
      onSend={() => true}
      onStop={() => undefined}
      onOpenAttachDrop={() => undefined}
      onModelChange={() => undefined}
      onAgentChange={() => undefined}
    />,
  );
  const dom = screen.getByRole('textbox') as HTMLElement & { editor?: Editor };
  editor = dom.editor ?? null;
  if (!editor) throw new Error('editor instance unavailable');
  return { editor };
}

function typeText(editor: Editor, text: string) {
  act(() => {
    editor.commands.insertContent(text, { emitUpdate: true });
  });
}

describe('ChatComposer 运行中排队入口', () => {
  it('streaming + multiTurn：Stop 与可用的 Queue 按钮并存', () => {
    const { editor } = renderComposer({ streaming: true, multiTurn: true });
    typeText(editor, 'next prompt');

    expect(screen.getByTitle('Stop')).toBeInTheDocument();
    const queue = screen.getByTitle('Queue message');
    expect(queue).toBeEnabled();
  });

  it('streaming + 能力未知：按钮存在但禁用，title 说明原因', () => {
    const { editor } = renderComposer({ streaming: true, multiTurn: false });
    typeText(editor, 'next prompt');

    const queue = screen.getByTitle('Queueing unavailable');
    expect(queue).toBeDisabled();
    // 仍然可停 —— 停掉当前回合并不会因为能力位关闭而失效
    expect(screen.getByTitle('Stop')).toBeEnabled();
  });

  it('非 streaming：按钮恢复为 Send（不显示 Stop）', () => {
    const { editor } = renderComposer({ streaming: false, multiTurn: false });
    typeText(editor, 'hello');

    expect(screen.getByTitle('Send')).toBeEnabled();
    expect(screen.queryByTitle('Stop')).not.toBeInTheDocument();
  });

  it('运行中空输入：只剩 Stop，不渲染发送/排队按钮（两个圆钮并排是噪音）', () => {
    renderComposer({ streaming: true, multiTurn: true });

    expect(screen.getByTitle('Stop')).toBeEnabled();
    expect(screen.queryByTitle('Queue message')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Queueing unavailable')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Send')).not.toBeInTheDocument();
  });

  it('运行中一旦有草稿，排队按钮出现且可用（「Enter 也能排队」仍可发现）', () => {
    const { editor } = renderComposer({ streaming: true, multiTurn: true });
    expect(screen.queryByTitle('Queue message')).not.toBeInTheDocument();

    typeText(editor, 'next prompt');

    expect(screen.getByTitle('Queue message')).toBeEnabled();
    expect(screen.getByTitle('Stop')).toBeEnabled();
  });

  it('非 streaming 空输入：发送按钮保留但禁用（不显示 Stop）', () => {
    renderComposer({ streaming: false, multiTurn: false });

    expect(screen.getByTitle('Send')).toBeDisabled();
    expect(screen.queryByTitle('Stop')).not.toBeInTheDocument();
  });
});
