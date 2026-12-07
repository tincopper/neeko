// @vitest-environment jsdom
/**
 * `pendingPrompt` 的消费：挂载后插入、autoSend 提交、streaming 只预填、
 * nonce 幂等、模型未落定不消费。
 *
 * 编辑器用真实注册表 + 一个假 Tiptap 实例：调制器边界在第三方 Editor 对象上，
 * 而 registry / submitComposer / store 都是被测协作方（mock 掉反而测不到接线）。
 */
import { renderHook } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  registerComposerEditor,
  unregisterComposerEditor,
} from '@/features/agent-chat/components/composer/editorRegistry';
import { useEditorStore } from '@/shared/store/editorStore';
import type { AgentChatTabData, ComposerDocJson } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

const { useAgentModelsMock } = vi.hoisted(() => ({
  useAgentModelsMock: vi.fn(),
}));
vi.mock('@/features/agent', () => ({ useAgentModels: useAgentModelsMock }));

import {
  consumePendingPrompt,
  isModelSelectionSettled,
  usePendingPromptConsumer,
} from '../usePendingPromptConsumer';

const WS = WorkspaceSession.of('p1', null);
const TAB_ID = 'c1';

function docOf(text: string): ComposerDocJson {
  return {
    type: 'doc',
    content: text ? [{ type: 'paragraph', content: [{ type: 'text', text }] }] : undefined,
  };
}

/** 一个只实现 composer 用到的链式 API 的假编辑器。 */
function createFakeEditor() {
  let text = '';
  const chain = {
    focus: () => chain,
    insertContent: (inserted: string) => {
      text += inserted;
      return chain;
    },
    run: () => true,
  };
  const editor = {
    isDestroyed: false,
    chain: () => chain,
    getJSON: () => docOf(text),
    commands: {
      clearContent: () => {
        text = '';
      },
    },
    text: () => text,
  };
  return editor;
}

function seedChat(data: Partial<AgentChatTabData> = {}): AgentChatTabData {
  const full: AgentChatTabData = { kind: 'agent-chat', agentId: 'opencode', ...data };
  useEditorStore.getState().addTab({
    id: TAB_ID,
    scope: { kind: 'workspace', session: WS },
    title: 'chat',
    data: full,
  });
  return full;
}

function pendingOf(): AgentChatTabData['pendingPrompt'] {
  const tab = useEditorStore.getState().tabs[WS.key]?.tabs.find((t) => t.id === TAB_ID);
  return tab?.data.kind === 'agent-chat' ? tab.data.pendingPrompt : undefined;
}

const available = {
  state: { kind: 'available' as const, models: [] },
  models: [],
  loading: false,
  reload: () => {},
};
const loading = {
  state: { kind: 'loading' as const },
  models: [],
  loading: true,
  reload: () => {},
};

let editor: ReturnType<typeof createFakeEditor>;

beforeEach(() => {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useAgentModelsMock.mockReturnValue(available);
  editor = createFakeEditor();
  registerComposerEditor(WS.key, TAB_ID, editor as unknown as Editor);
});

afterEach(() => {
  unregisterComposerEditor(WS.key, TAB_ID, editor as unknown as Editor);
  useAgentModelsMock.mockReset();
});

describe('isModelSelectionSettled', () => {
  it('没有目标模型 → 落定', () => {
    expect(
      isModelSelectionSettled({
        modelId: undefined,
        selectedModelId: null,
        catalogKind: 'loading',
      }),
    ).toBe(true);
  });

  it('已选中目标模型 → 落定（即使目录还在加载）', () => {
    expect(
      isModelSelectionSettled({ modelId: 'm1', selectedModelId: 'm1', catalogKind: 'loading' }),
    ).toBe(true);
  });

  it('目录仍在加载且选择不匹配 → 未落定', () => {
    expect(
      isModelSelectionSettled({ modelId: 'm1', selectedModelId: 'm2', catalogKind: 'loading' }),
    ).toBe(false);
  });

  it('目录加载完成 / 失败 / 不支持 → 视为落定', () => {
    for (const kind of ['available', 'error', 'unsupported', 'session-scoped'] as const) {
      expect(
        isModelSelectionSettled({ modelId: 'm1', selectedModelId: null, catalogKind: kind }),
      ).toBe(true);
    }
  });
});

describe('consumePendingPrompt', () => {
  it('插入文本并清空 pendingPrompt', () => {
    seedChat({ pendingPrompt: { text: 'review this code', autoSend: false, nonce: 'n1' } });
    const onSend = vi.fn();

    const consumed = consumePendingPrompt({
      tabKey: WS.key,
      tabId: TAB_ID,
      pending: pendingOf() ?? null,
      streaming: false,
      modelId: undefined,
      selectedModelId: null,
      catalogKind: 'available',
      onSend,
    });

    expect(consumed).toBe(true);
    expect(editor.text()).toBe('review this code ');
    expect(onSend).not.toHaveBeenCalled();
    expect(pendingOf()).toBeUndefined();
  });

  it('autoSend 且未 streaming → 提交', () => {
    seedChat({ pendingPrompt: { text: 'explain it', autoSend: true, nonce: 'n1' } });
    const onSend = vi.fn();

    consumePendingPrompt({
      tabKey: WS.key,
      tabId: TAB_ID,
      pending: pendingOf() ?? null,
      streaming: false,
      modelId: undefined,
      selectedModelId: null,
      catalogKind: 'available',
      onSend,
    });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0].promptText.trim()).toBe('explain it');
    expect(editor.text()).toBe('');
  });

  it('streaming 中即使 autoSend 开 → 只预填，不发送', () => {
    seedChat({ pendingPrompt: { text: 'explain it', autoSend: true, nonce: 'n1' } });
    const onSend = vi.fn();

    consumePendingPrompt({
      tabKey: WS.key,
      tabId: TAB_ID,
      pending: pendingOf() ?? null,
      streaming: true,
      modelId: undefined,
      selectedModelId: null,
      catalogKind: 'available',
      onSend,
    });

    expect(onSend).not.toHaveBeenCalled();
    expect(editor.text()).toBe('explain it ');
    expect(pendingOf()).toBeUndefined();
  });

  it('nonce 幂等：消费过一次后再次调用不重复插入', () => {
    seedChat({ pendingPrompt: { text: 'once', autoSend: true, nonce: 'n1' } });
    const onSend = vi.fn();
    const params = {
      tabKey: WS.key,
      tabId: TAB_ID,
      pending: pendingOf() ?? null,
      streaming: false,
      modelId: undefined,
      selectedModelId: null,
      catalogKind: 'available' as const,
      onSend,
    };

    expect(consumePendingPrompt(params)).toBe(true);
    expect(consumePendingPrompt(params)).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('nonce 不匹配（期间来了新投递）→ 不消费旧的那条', () => {
    seedChat({ pendingPrompt: { text: 'newer', autoSend: true, nonce: 'n2' } });
    const onSend = vi.fn();

    const consumed = consumePendingPrompt({
      tabKey: WS.key,
      tabId: TAB_ID,
      pending: { text: 'older', autoSend: true, nonce: 'n1' },
      streaming: false,
      modelId: undefined,
      selectedModelId: null,
      catalogKind: 'available',
      onSend,
    });

    expect(consumed).toBe(false);
    expect(editor.text()).toBe('');
    expect(pendingOf()?.text).toBe('newer');
  });

  it('模型未落定 → 不消费，pendingPrompt 保留', () => {
    seedChat({
      pendingPrompt: { text: 'wait for model', autoSend: true, nonce: 'n1' },
      modelId: 'm1',
    });
    const onSend = vi.fn();

    const consumed = consumePendingPrompt({
      tabKey: WS.key,
      tabId: TAB_ID,
      pending: pendingOf() ?? null,
      streaming: false,
      modelId: 'm1',
      selectedModelId: 'm2',
      catalogKind: 'loading',
      onSend,
    });

    expect(consumed).toBe(false);
    expect(editor.text()).toBe('');
    expect(pendingOf()?.text).toBe('wait for model');
  });

  it('composer 未登记 → 不消费（保留待挂载后消费）', () => {
    unregisterComposerEditor(WS.key, TAB_ID, editor as unknown as Editor);
    seedChat({ pendingPrompt: { text: 'later', autoSend: true, nonce: 'n1' } });

    const consumed = consumePendingPrompt({
      tabKey: WS.key,
      tabId: TAB_ID,
      pending: pendingOf() ?? null,
      streaming: false,
      modelId: undefined,
      selectedModelId: null,
      catalogKind: 'available',
      onSend: vi.fn(),
    });

    expect(consumed).toBe(false);
    expect(pendingOf()?.text).toBe('later');
  });
});

describe('usePendingPromptConsumer', () => {
  it('挂载即消费：插入 + 清空 + 不发送（autoSend 关）', () => {
    const data = seedChat({
      pendingPrompt: { text: 'just prefill', autoSend: false, nonce: 'n1' },
    });
    const onSend = vi.fn();

    renderHook(() =>
      usePendingPromptConsumer({
        tabKey: WS.key,
        tabId: TAB_ID,
        pending: data.pendingPrompt ?? null,
        streaming: false,
        agentId: 'claude',
        modelId: data.modelId,
        selectedModelId: null,
        onSend,
      }),
    );

    expect(editor.text()).toBe('just prefill ');
    expect(onSend).not.toHaveBeenCalled();
    expect(pendingOf()).toBeUndefined();
    // 模型目录必须问**落定后**的 agent（不是 tab data 的原始 agentId）。
    expect(useAgentModelsMock).toHaveBeenLastCalledWith('claude');
  });

  it('模型目录仍在加载时不消费；加载完成后自动消费', () => {
    useAgentModelsMock.mockReturnValue(loading);
    const data = seedChat({
      pendingPrompt: { text: 'after model', autoSend: true, nonce: 'n1' },
      modelId: 'm1',
    });
    const onSend = vi.fn();

    const { rerender } = renderHook(() =>
      usePendingPromptConsumer({
        tabKey: WS.key,
        tabId: TAB_ID,
        pending: data.pendingPrompt ?? null,
        streaming: false,
        agentId: 'opencode',
        modelId: data.modelId,
        selectedModelId: null,
        onSend,
      }),
    );

    expect(editor.text()).toBe('');
    expect(pendingOf()?.text).toBe('after model');

    useAgentModelsMock.mockReturnValue(available);
    rerender();

    // 落定后消费：autoSend 提交（编辑器被清空），且 pendingPrompt 不复存在。
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0].promptText.trim()).toBe('after model');
    expect(editor.text()).toBe('');
    expect(pendingOf()).toBeUndefined();
  });
});
