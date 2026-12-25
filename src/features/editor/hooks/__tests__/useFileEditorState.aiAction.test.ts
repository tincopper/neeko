/**
 * useFileEditorState 的 AI 动作登记（M3）：挂载时把"诊断上下文 → buildCodeMessage →
 * 派发"注册进 aiActionRegistry，诊断 UI（Problems 面板 / 编辑器 hover popup）由此
 * 跨面板触达（B1：agent 自己改文件，宿主只传上下文）。
 */
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  runAiActionForUri,
  unregisterAiActionHandler,
} from '@/features/editor/api/aiActionRegistry';
import { useProjectStore } from '@/shared/store/projectStore';
import type { FileTab } from '@/shared/types';
import { tabIdentityOf, fileRefFromLspUri } from '@/shared/utils/fileRef';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

import { useFileEditorState } from '../useFileEditorState';

const editorStateMock = vi.hoisted(() => ({
  tabs: {} as Record<string, { tabs: unknown[] }>,
  addTab: vi.fn(),
  activateTab: vi.fn(),
}));
vi.mock('@/shared/store/editorStore', () => ({
  useEditorStore: { getState: () => editorStateMock },
}));

// 选中 AI 的派发链在诊断测试里不参与：mock 掉，避免拖入 terminal 门面的重依赖。
// （行为契约由 useSelectionAiController.test.ts 覆盖。）
vi.mock('@/features/editor/selection-ai/dispatchTarget', () => ({
  listDispatchTargets: () => [],
  resolveDefaultTarget: () => ({ kind: 'new-chat', agentId: '', modelId: null }),
}));
vi.mock('@/features/editor/selection-ai/dispatchSelectionAi', () => ({
  dispatchSelectionAi: vi.fn(),
}));

const getAgent = vi.hoisted(() => vi.fn());
vi.mock('@/features/agent/api/agentApi', () => ({ getAgent }));

// 端口返回**新 tab 的 id**（`null` = 配额满），不再是 boolean：这里给一个 id，
// 表示「终端开出来了」。（`useFileEditorState` 只判 `!== null`。）
const createTaskTerminal = vi.hoisted(() => vi.fn(() => 'tab_1'));
vi.mock('@/features/terminal/api/taskTerminal', () => ({ createTaskTerminal }));

const sendToAgent = vi.fn(() => true);
vi.mock('@/shared/hooks/useEditorAgentActions', () => ({
  useEditorAgentActions: () => ({ sendToAgent }),
}));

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

const URI = 'file:///proj/main.go';
const IDENTITY = tabIdentityOf(fileRefFromLspUri(URI)!);

describe('useFileEditorState · AI 动作登记（aiActionRegistry）', () => {
  const viewRef: { current: import('@codemirror/view').EditorView | null } = { current: null };

  function renderState() {
    return renderHook(() =>
      useFileEditorState({ tab: TAB, projectPath: '/proj', editorViewRef: viewRef }),
    );
  }

  beforeEach(() => {
    sendToAgent.mockClear();
    sendToAgent.mockReturnValue(true);
    useProjectStore.setState({ projects: [{ id: 'p1', path: '/proj' }] });
  });

  afterEach(() => {
    unregisterAiActionHandler(IDENTITY);
  });

  it('挂载即登记：LSP uri 解析到本编辑器页并派发（1-based 行 + 诊断消息）', () => {
    renderState();

    const sent = runAiActionForUri(URI, {
      action: 'fix',
      startLine: 4,
      endLine: 4,
      diagnosticMessage: 'undefined: fmt',
    });

    expect(sent).toBe(true);
    expect(sendToAgent).toHaveBeenCalledWith(
      'p1',
      'fix the following problem in this go code at main.go:4-4: undefined: fmt',
    );
  });

  it('explain 同路（诊断上下文完整传达）', () => {
    renderState();

    runAiActionForUri(URI, {
      action: 'explain',
      startLine: 2,
      endLine: 5,
      diagnosticMessage: 'mismatched types',
    });

    expect(sendToAgent).toHaveBeenCalledWith(
      'p1',
      'explain the following problem in this go code at main.go:2-5: mismatched types',
    );
  });

  it('没有 agent 终端时经 terminal 端口创建 taskCommand 终端（F2：editor 不手造 Tab）', async () => {
    sendToAgent.mockReturnValue(false);
    createTaskTerminal.mockClear();
    vi.mocked(getAgent).mockResolvedValue({
      id: 'opencode',
      name: 'OpenCode',
      command: 'opencode',
      args: [],
      env: {},
      prompt_args: ['run', '--pure', '--dangerously-skip-permissions=true', '-f'],
      interactive_prompt_args: ['--prompt'],
      post_prompt_args: null,
    });
    renderState();

    const sent = runAiActionForUri(URI, {
      action: 'fix',
      startLine: 1,
      endLine: 1,
      diagnosticMessage: 'm',
    });

    expect(sent).toBe(true);
    // terminal 端口唯一入口：taskCommand 与 buildAgentPromptCommand 输出一致
    //（PTY 直接执行 taskCommand，打开 opencode CLI 并预填 prompt，交互 TUI 形态）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(createTaskTerminal).toHaveBeenCalledTimes(1);
    expect(createTaskTerminal).toHaveBeenCalledWith('p1', {
      agentId: 'opencode',
      agentName: 'OpenCode',
      taskCommand:
        "opencode --prompt 'fix the following problem in this go code at main.go:1-1: m'",
    });
    // editor 侧不再直写 editorStore（配额/ID 收敛 terminal 域）
    expect(editorStateMock.addTab).not.toHaveBeenCalled();
  });

  it('卸载即注销：不再派发', () => {
    const { unmount } = renderState();
    unmount();

    expect(runAiActionForUri(URI, { action: 'fix', startLine: 1, endLine: 1 })).toBe(false);
    expect(sendToAgent).not.toHaveBeenCalled();
  });
});
