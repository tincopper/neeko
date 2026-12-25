import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  resetLibraryState,
  setPromptDialogHostMounted,
  useLibraryStore,
} from '@/features/library/store/libraryStore';
import { insertIntoActiveInput } from '@/shared/inputs/activeInput';
import { registerInsertPort, unregisterInsertPort } from '@/shared/inputs/insertPorts';
import { useOverlayStore } from '@/shared/store/overlayStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { PromptResource, PromptVariable } from '@/shared/types/library';
import { flushMicrotasks } from '@/testing/async';
import { createProject } from '@/testing/factories';

const hoisted = vi.hoisted(() => ({
  toast: vi.fn(),
  api: {
    current: {} as {
      insertToTerminal?: (text: string) => boolean;
      insertToAgentInput?: (text: string) => void;
      insertToCurrentInput?: (text: string) => boolean;
    },
  },
}));

vi.mock('@/shared/contexts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/contexts')>();
  return {
    ...actual,
    useTerminalInsert: () => ({ api: hoisted.api.current, register: vi.fn(() => () => {}) }),
    useAppContext: () => ({ showToast: hoisted.toast }),
  };
});

vi.mock('@/features/library/api/libraryApi', () => ({
  listPrompts: vi.fn().mockResolvedValue([]),
  savePrompt: vi.fn().mockResolvedValue(undefined),
  updatePrompt: vi.fn().mockResolvedValue(undefined),
  deletePrompt: vi.fn().mockResolvedValue(undefined),
  recordPromptUsage: vi.fn().mockResolvedValue(undefined),
}));

import PromptDialogHost from '../PromptDialogHost';

function promptFixture(over: Partial<PromptResource> & { id: string }): PromptResource {
  return {
    name: `prompt-${over.id}`,
    description: null,
    content: `content-${over.id}`,
    slash: null,
    tags: [],
    scope: 'global',
    favorite: false,
    usageCount: 0,
    lastUsedAt: null,
    createdAt: 1,
    updatedAt: 2,
    ...over,
  };
}

/**
 * 渲染宿主并打开变量弹窗，返回「确认 / 取消后结算的渲染文本」Promise 与 `unmount`。
 *
 * `openVariableDialog` 必须包在 `act` 里（store 写入会同步触发渲染），且要等
 * `Fill Variables` 出现后才能查询输入框 —— 这两个约束在 6 个用例里逐字重复过。
 */
async function openVariableForm(
  content: string,
  variables?: PromptVariable[],
): Promise<{ rendered: Promise<string | null>; unmount: () => void }> {
  const { unmount } = render(<PromptDialogHost />);
  let rendered!: Promise<string | null>;
  act(() => {
    rendered = useLibraryStore.getState().openVariableDialog(content, variables);
  });
  await act(async () => {
    await flushMicrotasks();
  });
  screen.getByText('Fill Variables');
  return { rendered, unmount };
}

/**
 * 宿主存在的理由：三个 prompt 弹窗的开关是**全局 store 状态**，触发点却不只在 Library 视图
 * （状态栏 Prompts chip、命令面板）。渲染点一旦落在中心视图子树里（settings 视图整体卸载、
 * 历史上 Library 还要等首进才挂载），flag 翻起时没有消费者 ⇒ 弹窗不出现、
 * `openVariableDialog` 的 Promise 永久悬挂、插入静默丢失。
 * 下列用例即该缺陷（store 驱动弹窗必须有应用级唯一渲染点）的回归守卫 —— 全部**不挂** LibraryPanel。
 */
describe('PromptDialogHost — prompt 弹窗的唯一渲染点', () => {
  beforeEach(() => {
    resetLibraryState();
    setPromptDialogHostMounted(false);
    useOverlayStore.getState().reset();
    useProjectStore.setState({ activeProject: null, activeProjectId: null });
    hoisted.api.current = {};
    hoisted.toast.mockClear();
  });

  it('仅凭变量请求即渲染 Fill Variables 表单，确认后回传渲染文本', async () => {
    const { rendered } = await openVariableForm('hi {{name}}');

    expect(screen.getByLabelText('name')).toHaveValue('');

    fireEvent.change(screen.getByLabelText('name'), { target: { value: 'tom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));

    await expect(rendered).resolves.toBe('hi tom');
    expect(useLibraryStore.getState().variableRequest).toBeNull();
  });

  it('变量定义里的 default 预填到输入框，确认后按预填值渲染', async () => {
    const { rendered } = await openVariableForm('hi {{name}}', [{ name: 'name', default: 'tom' }]);

    expect(screen.getByLabelText('name')).toHaveValue('tom');
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));

    await expect(rendered).resolves.toBe('hi tom');
  });

  it('用户改写 default 后以输入框内容为准', async () => {
    const { rendered } = await openVariableForm('hi {{name}}', [{ name: 'name', default: 'tom' }]);

    fireEvent.change(screen.getByLabelText('name'), { target: { value: 'jerry' } });
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));

    await expect(rendered).resolves.toBe('hi jerry');
  });

  it('项目上下文能提供的变量优先于 default', async () => {
    useProjectStore.setState({
      activeProjectId: null,
      activeProject: createProject({
        git_info: {
          current_branch: 'feat/live',
          branches: [],
          worktrees: [],
          git_provider: 'github',
        },
      }),
    });
    const { rendered } = await openVariableForm('branch={{branch}}', [
      { name: 'branch', default: 'main' },
    ]);

    expect(screen.getByLabelText('branch')).toHaveValue('feat/live');
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));

    await expect(rendered).resolves.toBe('branch=feat/live');
  });

  it('仅凭 editorOpen 即渲染 prompt 编辑表单', () => {
    render(<PromptDialogHost />);

    act(() => {
      useLibraryStore.setState({ editorOpen: true, editorKind: 'prompt' });
    });

    expect(screen.getByText('New Prompt')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
  });

  it('仅凭 insertOpen 即渲染插入选择器并列出 prompts', () => {
    render(<PromptDialogHost />);

    act(() => {
      useLibraryStore.setState({
        insertOpen: true,
        prompts: [promptFixture({ id: 'p1', name: 'Review' })],
      });
    });

    expect(screen.getByPlaceholderText(/Search prompts/)).toBeInTheDocument();
    expect(screen.getByText('Review')).toBeInTheDocument();
  });

  /**
   * 选择器必须先关再投递：含 `{{var}}` 的 prompt 投递会立刻拉起变量表单，两个 modal
   * 同帧共存会互抢焦点陷阱（Radix modal 的 focus trap 只能有一个活动宿主）。
   */
  it('选择器选中含 {{var}} 的项：先关选择器，再弹变量表单', async () => {
    const insertToCurrentInput = vi.fn(() => true);
    hoisted.api.current = { insertToCurrentInput };
    render(<PromptDialogHost />);

    act(() => {
      useLibraryStore.setState({
        insertOpen: true,
        prompts: [promptFixture({ id: 'p1', name: 'Review', content: 'hi {{name}}' })],
      });
    });

    // 左键 = 插入当前（右键 / Shift+Enter 才是 terminal），见该行的 title 提示。
    fireEvent.click(screen.getByText('Review'));

    expect(useLibraryStore.getState().insertOpen).toBe(false);
    expect(screen.queryByPlaceholderText(/Search prompts/)).not.toBeInTheDocument();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Fill Variables')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));

    // 投递在 openVariableDialog 的 `.then` 微任务里，必须等它跑完。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(insertToCurrentInput).toHaveBeenCalledWith('hi {{name}}');
  });

  it('选择器左键：默认插入当前输入框', () => {
    const insertToCurrentInput = vi.fn(() => true);
    hoisted.api.current = { insertToCurrentInput };
    render(<PromptDialogHost />);

    act(() => {
      useLibraryStore.setState({
        insertOpen: true,
        prompts: [promptFixture({ id: 'p1', name: 'Review', content: 'review this diff' })],
      });
    });

    fireEvent.click(screen.getByText('Review'));

    expect(insertToCurrentInput).toHaveBeenCalledWith('review this diff');
    expect(useLibraryStore.getState().insertOpen).toBe(false);
  });

  it('选择器 Enter：插入当前（不把选择器搜索框当目标）', () => {
    const calls: string[] = [];
    registerInsertPort({
      id: 'agent-composer:host-test',
      kind: 'agent-composer',
      sessionKey: 'session-a',
      el: null,
      isActive: () => true,
      insert: (text) => {
        calls.push(text);
        return true;
      },
    });
    try {
      hoisted.api.current = {
        insertToCurrentInput: (text) => insertIntoActiveInput('session-a', text),
      };
      render(<PromptDialogHost />);

      act(() => {
        useLibraryStore.setState({
          insertOpen: true,
          prompts: [promptFixture({ id: 'p1', name: 'Review', content: 'review this diff' })],
        });
      });

      const search = screen.getByPlaceholderText(/Search prompts/);
      search.focus();
      expect(search).toHaveFocus();
      fireEvent.keyDown(search, { key: 'Enter' });

      expect(calls).toEqual(['review this diff']);
    } finally {
      unregisterInsertPort('agent-composer:host-test');
    }
  });

  it('选择器 Shift+Enter / 右键：仍显式插入终端', () => {
    const insertToCurrentInput = vi.fn(() => true);
    const insertToTerminal = vi.fn(() => true);
    hoisted.api.current = { insertToCurrentInput, insertToTerminal };
    render(<PromptDialogHost />);

    act(() => {
      useLibraryStore.setState({
        insertOpen: true,
        prompts: [promptFixture({ id: 'p1', name: 'Review', content: 'review this diff' })],
      });
    });

    const search = screen.getByPlaceholderText(/Search prompts/);
    fireEvent.keyDown(search, { key: 'Enter', shiftKey: true });
    expect(insertToTerminal).toHaveBeenCalledWith('review this diff');
    expect(insertToCurrentInput).not.toHaveBeenCalled();

    act(() => {
      useLibraryStore.setState({ insertOpen: true });
    });
    fireEvent.contextMenu(screen.getByText('Review'));
    expect(insertToTerminal).toHaveBeenCalledTimes(2);
    expect(insertToCurrentInput).not.toHaveBeenCalled();
  });

  it('含 {{var}} 的 prompt：变量表单确认后仍落到打开选择器前聚焦的输入端口', async () => {
    const calls: string[] = [];
    const root = document.createElement('div');
    const box = document.createElement('textarea');
    root.appendChild(box);
    document.body.appendChild(root);
    registerInsertPort({
      id: 'agent-composer:host-var',
      kind: 'agent-composer',
      sessionKey: 'session-a',
      el: root,
      isActive: () => false,
      insert: (text) => {
        calls.push(text);
        return true;
      },
    });
    try {
      hoisted.api.current = {
        insertToCurrentInput: (text) => insertIntoActiveInput('session-a', text),
      };
      box.focus();
      render(<PromptDialogHost />);

      act(() => {
        useLibraryStore.setState({
          insertOpen: true,
          prompts: [promptFixture({ id: 'p1', name: 'Review', content: 'hi {{name}}' })],
        });
      });
      fireEvent.click(screen.getByText('Review'));
      await act(async () => {
        await flushMicrotasks();
      });
      expect(screen.getByText('Fill Variables')).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('name'), { target: { value: 'tom' } });
      fireEvent.click(screen.getByRole('button', { name: 'Insert' }));

      await act(async () => {
        await flushMicrotasks();
      });
      expect(calls).toEqual(['hi tom']);
    } finally {
      unregisterInsertPort('agent-composer:host-var');
      root.remove();
    }
  });

  it('取消变量表单结算为 null 并清空请求', async () => {
    const { rendered } = await openVariableForm('hi {{name}}');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await expect(rendered).resolves.toBeNull();
    expect(useLibraryStore.getState().variableRequest).toBeNull();
  });

  it('宿主未挂载时请求立即结算为 null（fail-closed，绝不悬挂）', async () => {
    const rendered = await useLibraryStore.getState().openVariableDialog('hi {{name}}');

    expect(rendered).toBeNull();
    expect(useLibraryStore.getState().variableRequest).toBeNull();
  });

  it('宿主卸载时在途请求按 null 结算（await 方不得永久挂起）', async () => {
    const { rendered, unmount } = await openVariableForm('hi {{name}}');
    expect(useLibraryStore.getState().variableRequest).toEqual({
      content: 'hi {{name}}',
      variables: [],
    });

    unmount();

    await expect(rendered).resolves.toBeNull();
    expect(useLibraryStore.getState().variableRequest).toBeNull();
  });

  it('三个弹窗打开期间上报浮层、关闭后撤销（Browser 子 webview 的 z-order 依据）', () => {
    const { unmount } = render(<PromptDialogHost />);

    act(() => {
      useLibraryStore.getState().openVariableDialog('hi {{name}}');
    });
    expect(useOverlayStore.getState().open['prompt-variables']).toBe(true);
    act(() => {
      useLibraryStore.getState().settleVariableDialog(null);
    });
    expect(useOverlayStore.getState().open['prompt-variables']).toBe(false);

    act(() => {
      useLibraryStore.getState().openEditor();
    });
    expect(useOverlayStore.getState().open['prompt-editor']).toBe(true);
    act(() => {
      useLibraryStore.getState().closeEditor();
    });
    expect(useOverlayStore.getState().open['prompt-editor']).toBe(false);

    act(() => {
      useLibraryStore.getState().openInsert();
    });
    expect(useOverlayStore.getState().open['prompt-insert']).toBe(true);
    act(() => {
      useLibraryStore.getState().closeInsert();
    });
    expect(useOverlayStore.getState().open['prompt-insert']).toBe(false);

    expect(useOverlayStore.getState().count).toBe(0);
    unmount();
  });
});
