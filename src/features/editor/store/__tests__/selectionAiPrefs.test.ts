// @vitest-environment jsdom
/**
 * 选中 AI 的按项目偏好：默认值、写入、以及 `partialize` 只持久化 `byProject`。
 *
 * 「只存 byProject」不是整洁偏好：持久化 transient 字段会让每次面板打开都读回上一轮
 * 的临时状态（且没有消费者），而 store 里的 action 也无法被序列化。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import type { SelectionAiPref } from '../../selection-ai/dispatchTarget';
import { useSelectionAiPrefsStore } from '../selectionAiPrefs';

const PREF: SelectionAiPref = {
  target: { kind: 'cli-terminal', tabId: 't1' },
  newChat: { agentId: 'pi', modelId: 'v4' },
  autoSend: false,
};

beforeEach(() => {
  localStorage.clear();
  useSelectionAiPrefsStore.setState({ byProject: {} });
});

describe('selectionAiPrefs', () => {
  it('未写入的项目返回默认偏好：新建 Chat + 自动发送开', () => {
    const p = useSelectionAiPrefsStore.getState().getPref('p1');
    expect(p.target).toEqual({ kind: 'new-chat', agentId: '', modelId: null });
    expect(p.newChat).toEqual({ agentId: '', modelId: null });
    expect(p.autoSend).toBe(true);
  });

  it('每个项目各存一份，互不影响', () => {
    useSelectionAiPrefsStore.getState().setPref('p1', PREF);
    expect(useSelectionAiPrefsStore.getState().getPref('p1')).toEqual(PREF);
    expect(useSelectionAiPrefsStore.getState().getPref('p2').target).toEqual({
      kind: 'new-chat',
      agentId: '',
      modelId: null,
    });
  });

  it('setPref 覆盖同一项目的上一条', () => {
    useSelectionAiPrefsStore.getState().setPref('p1', PREF);
    const next: SelectionAiPref = { ...PREF, autoSend: true };
    useSelectionAiPrefsStore.getState().setPref('p1', next);
    expect(useSelectionAiPrefsStore.getState().getPref('p1')).toEqual(next);
  });

  it('partialize 只持久化 byProject（不落 action / transient 字段）', () => {
    useSelectionAiPrefsStore.getState().setPref('p1', PREF);
    const partialize = useSelectionAiPrefsStore.persist.getOptions().partialize;
    expect(partialize).toBeTypeOf('function');

    const snapshot = partialize!(useSelectionAiPrefsStore.getState());
    expect(snapshot).toEqual({ byProject: { p1: PREF } });
    expect(Object.keys(snapshot as object)).toEqual(['byProject']);
  });

  it('写入后落到 localStorage（重启可恢复）', () => {
    useSelectionAiPrefsStore.getState().setPref('p1', PREF);
    const raw = localStorage.getItem('neeko-selection-ai-prefs');
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw as string) as { state: { byProject: Record<string, unknown> } };
    expect(parsed.state.byProject.p1).toEqual(PREF);
  });

  it('内存态清空后 rehydrate 能读回上次选择（重启恢复，AC7）', async () => {
    useSelectionAiPrefsStore.getState().setPref('p1', PREF);
    const persisted = localStorage.getItem('neeko-selection-ai-prefs');
    expect(persisted).not.toBeNull();

    // 模拟「重启」：内存态清空（setState 同时会写回空快照），再把落盘值放回去。
    useSelectionAiPrefsStore.setState({ byProject: {} });
    localStorage.setItem('neeko-selection-ai-prefs', persisted as string);

    await useSelectionAiPrefsStore.persist.rehydrate();

    expect(useSelectionAiPrefsStore.getState().getPref('p1')).toEqual(PREF);
  });
});
