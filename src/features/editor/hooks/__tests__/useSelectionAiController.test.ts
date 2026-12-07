/**
 * 选中 AI 的宿主接线：派发成功 → 写回偏好 + 闭面板 + 清选区；失败 → 保留面板与选区。
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiDispatchTarget } from '@/features/editor/selection-ai/dispatchTarget';
import { useSelectionAiPrefsStore } from '@/features/editor/store/selectionAiPrefs';
import type { FileTab } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { useSelectionAiController } from '../useSelectionAiController';

const dispatchSelectionAi = vi.hoisted(() => vi.fn());
vi.mock('@/features/editor/selection-ai/dispatchSelectionAi', () => ({ dispatchSelectionAi }));

const NEW_CHAT: AiDispatchTarget = { kind: 'new-chat', agentId: '', modelId: null };
vi.mock('@/features/editor/selection-ai/dispatchTarget', () => ({
  listDispatchTargets: () => [NEW_CHAT],
  resolveDefaultTarget: () => NEW_CHAT,
}));

vi.mock('@/shared/hooks/useEditorAgentActions', () => ({
  useEditorAgentActions: () => ({ sendToAgent: vi.fn(() => true) }),
}));

// 选中 AI 派发已被 mock；这里再隔离诊断路径的启动端口（本用例不触发）。
vi.mock('@/features/terminal/api/taskTerminal', () => ({ createTaskTerminal: vi.fn(() => null) }));
vi.mock('@/features/agent/api/agentApi', () => ({ getAgent: vi.fn() }));

vi.mock('@/shared/utils/codemirror', () => ({
  getCachedLanguageExtension: () => null,
  getLanguageExtension: () => Promise.resolve(null),
  isMarkdownFile: () => false,
}));

const TAB: FileTab = {
  id: 'p1:/proj/main.go',
  workspace: WorkspaceSession.of('p1', null),
  filePath: '/proj/main.go',
  fileName: 'main.go',
  content: { path: '/proj/main.go', content: 'package main\n', size: 13, is_binary: false },
  isDirty: false,
};

function renderState() {
  return renderHook(() => useSelectionAiController({ tab: TAB, projectPath: '/proj' }));
}

beforeEach(() => {
  dispatchSelectionAi.mockReset();
  useSelectionAiPrefsStore.setState({ byProject: {} });
});

describe('useSelectionAiController · 选中 AI 派发', () => {
  it('⌘K 快捷键：无选区不拦截，有选区展开面板并拦截', () => {
    const { result } = renderState();

    expect(result.current.askSelectionRef.current()).toBe(false);

    act(() => result.current.setSelectionLines({ startLine: 1, endLine: 2 }));
    let intercepted = false;
    act(() => {
      intercepted = result.current.askSelectionRef.current();
    });
    expect(intercepted).toBe(true);
    expect(result.current.selectionAi.panelOpen).toBe(true);
  });

  it('成功：派发到所选目标 + 写回偏好 + 关闭面板并清选区', async () => {
    dispatchSelectionAi.mockResolvedValue({ ok: true });
    const { result } = renderState();

    act(() => result.current.setSelectionLines({ startLine: 1, endLine: 2 }));
    act(() => result.current.setToolbarPos({ top: 1, left: 2 }));
    act(() => result.current.selectionAi.onOpenPanel());

    let res: Awaited<ReturnType<typeof result.current.selectionAi.onAsk>> | undefined;
    await act(async () => {
      res = await result.current.selectionAi.onAsk(NEW_CHAT, 'why is this?', true);
    });

    expect(res).toEqual({ ok: true });
    expect(dispatchSelectionAi).toHaveBeenCalledWith(
      TAB.workspace,
      NEW_CHAT,
      'why is this? (context: main.go:1-2)',
      { autoSend: true },
    );

    expect(result.current.selectionAi.panelOpen).toBe(false);
    expect(result.current.selectionLines).toBeNull();
    expect(result.current.toolbarPos).toBeNull();
    expect(useSelectionAiPrefsStore.getState().getPref('p1')).toEqual({
      target: NEW_CHAT,
      newChat: { agentId: '', modelId: null },
      autoSend: true,
    });
  });

  it('失败：返回错误、保留面板与选区、不写偏好', async () => {
    dispatchSelectionAi.mockResolvedValue({ ok: false, error: 'agent 未配置' });
    const { result } = renderState();

    act(() => result.current.setSelectionLines({ startLine: 3, endLine: 4 }));
    act(() => result.current.selectionAi.onOpenPanel());

    let res: Awaited<ReturnType<typeof result.current.selectionAi.onAsk>> | undefined;
    await act(async () => {
      res = await result.current.selectionAi.onAsk(NEW_CHAT, 'q', false);
    });

    expect(res).toEqual({ ok: false, error: 'agent 未配置' });
    expect(result.current.selectionLines).toEqual({ startLine: 3, endLine: 4 });
    expect(result.current.selectionAi.panelOpen).toBe(true);
    expect(useSelectionAiPrefsStore.getState().byProject.p1).toBeUndefined();
  });

  it('快捷动作：按 action 构造消息，autoSend 透传', async () => {
    dispatchSelectionAi.mockResolvedValue({ ok: true });
    const { result } = renderState();

    act(() => result.current.setSelectionLines({ startLine: 2, endLine: 5 }));

    await act(async () => {
      await result.current.selectionAi.onQuickAction('explain', NEW_CHAT, false);
    });

    expect(dispatchSelectionAi).toHaveBeenCalledWith(
      TAB.workspace,
      NEW_CHAT,
      'explain the go code at main.go:2-5',
      { autoSend: false },
    );
  });

  it('new-chat 成功时把 Agent / 模型写进偏好', async () => {
    dispatchSelectionAi.mockResolvedValue({ ok: true });
    const { result } = renderState();
    const target: AiDispatchTarget = { kind: 'new-chat', agentId: 'claude', modelId: 'm1' };

    act(() => result.current.setSelectionLines({ startLine: 1, endLine: 1 }));

    await act(async () => {
      await result.current.selectionAi.onAsk(target, 'q', true);
    });

    expect(useSelectionAiPrefsStore.getState().getPref('p1').newChat).toEqual({
      agentId: 'claude',
      modelId: 'm1',
    });
  });
});
