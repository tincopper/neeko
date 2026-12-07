// @vitest-environment node
/**
 * 派发目标候选枚举与默认目标解析（纯逻辑）。
 *
 * 三档回落的顺序是 PRD D4：上次目标（仍存在）→ 前台 Agent CLI 终端 → 新建 Chat。
 * 候选顺序必须与 tab 栏视觉序一致（R5 / AC3）—— 这是本文件与 terminal 领域的
 * 「唯一顺序口径」共用同一份 `selectOrderedTabs`，而不是另起一套排序。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import type { TabData } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import {
  listDispatchTargets,
  resolveDefaultTarget,
  type AiDispatchTarget,
  type SelectionAiPref,
} from '../dispatchTarget';

const WS = WorkspaceSession.of('p1', null);

function pref(overrides: Partial<SelectionAiPref> = {}): SelectionAiPref {
  return {
    target: { kind: 'new-chat', agentId: '', modelId: null },
    newChat: { agentId: '', modelId: null },
    autoSend: true,
    ...overrides,
  };
}

function terminalTab(id: string, agentId: string | null): TabData {
  return { kind: 'terminal', agentId };
}

function chatTab(id: string, agentId?: string): TabData {
  return { kind: 'agent-chat', agentId };
}

function addTab(id: string, data: TabData, title = id): void {
  useEditorStore.getState().addTab({
    id,
    scope: { kind: 'workspace', session: WS },
    title,
    data,
  });
}

beforeEach(() => {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
});

describe('listDispatchTargets', () => {
  it('只列 Agent CLI 终端与 Chat tab，顺序与 tab 栏视觉序一致，末尾追加两个新建项', () => {
    addTab('t1', terminalTab('t1', 'claude'));
    addTab('c1', chatTab('c1', 'opencode'));
    addTab('t2', terminalTab('t2', 'codex'));
    addTab('plain', terminalTab('plain', null)); // 普通终端不是派发目标

    const targets = listDispatchTargets(WS, pref({ newChat: { agentId: 'pi', modelId: 'm1' } }));

    expect(targets).toEqual<AiDispatchTarget[]>([
      { kind: 'cli-terminal', tabId: 't1' },
      { kind: 'chat-tab', tabId: 'c1' },
      { kind: 'cli-terminal', tabId: 't2' },
      { kind: 'new-chat', agentId: 'pi', modelId: 'm1' },
      { kind: 'new-cli', agentId: 'pi' },
    ]);
  });

  it('没有打开的 tab 时只有两个新建项', () => {
    expect(listDispatchTargets(WS, pref())).toEqual<AiDispatchTarget[]>([
      { kind: 'new-chat', agentId: '', modelId: null },
      { kind: 'new-cli', agentId: '' },
    ]);
  });

  it('跨 session 不串：只列本 workspace 空间的 tab', () => {
    const wt = WorkspaceSession.of('p1', '/wt/a');
    addTab('main-t', terminalTab('main-t', 'claude'));
    useEditorStore.getState().addTab({
      id: 'wt-t',
      scope: { kind: 'workspace', session: wt },
      title: 'wt-t',
      data: terminalTab('wt-t', 'claude'),
    });

    const targets = listDispatchTargets(WS, pref());
    expect(targets.some((t) => t.kind === 'cli-terminal' && t.tabId === 'wt-t')).toBe(false);
    expect(targets.some((t) => t.kind === 'cli-terminal' && t.tabId === 'main-t')).toBe(true);
  });

  it('按重排后的视觉序枚举（不是创建序）', () => {
    addTab('a', terminalTab('a', 'claude'));
    addTab('b', chatTab('b'));
    addTab('c', terminalTab('c', 'codex'));
    // 把 c 拖到最前 → 视觉序 c → a → b
    useEditorStore.getState().reorderTab(WS.key, 'left', 'c', 'a');

    const targets = listDispatchTargets(WS, pref()).filter(
      (t) => t.kind === 'cli-terminal' || t.kind === 'chat-tab',
    );
    expect(targets).toEqual<AiDispatchTarget[]>([
      { kind: 'cli-terminal', tabId: 'c' },
      { kind: 'cli-terminal', tabId: 'a' },
      { kind: 'chat-tab', tabId: 'b' },
    ]);
  });
});

describe('resolveDefaultTarget（三档回落）', () => {
  const candidates: AiDispatchTarget[] = [
    { kind: 'cli-terminal', tabId: 't1' },
    { kind: 'chat-tab', tabId: 'c1' },
    { kind: 'cli-terminal', tabId: 't2' },
    { kind: 'new-chat', agentId: 'pi', modelId: 'm1' },
    { kind: 'new-cli', agentId: 'pi' },
  ];

  function seedOpenTabs(): void {
    addTab('t1', terminalTab('t1', 'claude'));
    addTab('c1', chatTab('c1'));
    addTab('t2', terminalTab('t2', 'codex'));
  }

  it('第一档：上次目标仍存在 → 用它', () => {
    seedOpenTabs();
    useEditorStore.getState().activateTab(WS.key, 't1');
    const p = pref({ target: { kind: 'chat-tab', tabId: 'c1' } });
    expect(resolveDefaultTarget(WS, p, listDispatchTargets(WS, p))).toEqual({
      kind: 'chat-tab',
      tabId: 'c1',
    });
  });

  it('第二档：上次 tabId 已失效 → 前台 CLI 终端（不是视觉序首个）', () => {
    seedOpenTabs();
    // 前台是 t2，视觉序首个是 t1：回落必须取**前台**那个
    useEditorStore.getState().activateTab(WS.key, 't2');
    const p = pref({ target: { kind: 'cli-terminal', tabId: 'gone' } });
    expect(resolveDefaultTarget(WS, p, listDispatchTargets(WS, p))).toEqual({
      kind: 'cli-terminal',
      tabId: 't2',
    });
  });

  it('第三档：没有 CLI 终端 → 新建 Chat（沿用偏好的 Agent/模型）', () => {
    addTab('c1', chatTab('c1'));
    const p = pref({
      target: { kind: 'cli-terminal', tabId: 'gone' },
      newChat: { agentId: 'deepseek-harness', modelId: 'v4' },
    });
    expect(resolveDefaultTarget(WS, p, listDispatchTargets(WS, p))).toEqual({
      kind: 'new-chat',
      agentId: 'deepseek-harness',
      modelId: 'v4',
    });
  });

  it('空候选 → 仍回落到偏好里的新建 Chat（不会返回 undefined）', () => {
    const p = pref({
      target: { kind: 'chat-tab', tabId: 'gone' },
      newChat: { agentId: 'pi', modelId: null },
    });
    expect(resolveDefaultTarget(WS, p, [])).toEqual({
      kind: 'new-chat',
      agentId: 'pi',
      modelId: null,
    });
  });

  it('上次目标是新建 Chat → 保留其 Agent/模型', () => {
    const p = pref({
      target: { kind: 'new-chat', agentId: 'claude-code', modelId: 'sonnet' },
      newChat: { agentId: 'pi', modelId: null },
    });
    const resolved = resolveDefaultTarget(WS, p, candidates);
    expect(resolved).toEqual({
      kind: 'new-chat',
      agentId: 'claude-code',
      modelId: 'sonnet',
    });
  });

  it('上次目标是新建终端 → 保留其 Agent', () => {
    const p = pref({
      target: { kind: 'new-cli', agentId: 'opencode' },
      newChat: { agentId: 'pi', modelId: null },
    });
    expect(resolveDefaultTarget(WS, p, candidates)).toEqual({
      kind: 'new-cli',
      agentId: 'opencode',
    });
  });
});
