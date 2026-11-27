// @vitest-environment node
/**
 * taskTerminal 端口（F2）：配额/ID/排序收敛 terminal 域 —— editor 侧只调它，不手造 Tab。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { activeTabIdOf, useEditorStore } from '@/shared/store/editorStore';
import { MAX_TERMINAL_TABS } from '@/shared/utils/terminalTabTitle';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { createTaskTerminal } from '../taskTerminal';

const PROJECT_ID = 'task-terminal-test';

const SPACE = WorkspaceSession.of(PROJECT_ID, null).key;

describe('createTaskTerminal', () => {
  beforeEach(() => {
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
  });

  it('创建 terminal tab 并携带 taskCommand，随即激活', () => {
    const tabId = createTaskTerminal(PROJECT_ID, {
      agentId: 'opencode',
      agentName: 'OpenCode',
      taskCommand: "opencode --prompt 'fix it'",
    });

    const projectTabs = useEditorStore.getState().tabs[SPACE];
    expect(projectTabs.tabs).toHaveLength(1);
    const tab = projectTabs.tabs[0];
    // 返回值就是新 tab 的 id：`run-single` 靠它把执行记录指回这个终端。
    expect(tabId).toBe(tab.id);
    expect(tab.data.kind).toBe('terminal');
    if (tab.data.kind === 'terminal') {
      expect(tab.data.agentId).toBe('opencode');
      expect(tab.data.taskCommand).toBe("opencode --prompt 'fix it'");
    }
    // 占位标题 = agent 名；真实标题由注册表在 prompt 到达后于渲染期覆盖
    expect(tab.title).toBe('OpenCode');
    expect(activeTabIdOf(SPACE)).toBe(tab.id);
  });

  it('initialPrompt 形态：不写 taskCommand（否则 PTY 直接跑命令、没有可打字的 TUI）', () => {
    createTaskTerminal(PROJECT_ID, {
      agentId: 'pi',
      agentName: 'Pi',
      initialPrompt: 'Title: 修个 bug',
    });

    const tab = useEditorStore.getState().tabs[SPACE].tabs[0];
    expect(tab.data.kind).toBe('terminal');
    if (tab.data.kind === 'terminal') {
      expect(tab.data.initialPrompt).toBe('Title: 修个 bug');
      expect(tab.data.taskCommand).toBeUndefined();
    }
  });

  it('两个都给时 taskCommand 赢（PTY 直接执行命令，那条指令不会再被投递一次）', () => {
    createTaskTerminal(PROJECT_ID, {
      agentId: 'pi',
      taskCommand: 'pi',
      initialPrompt: 'should be dropped',
    });

    const tab = useEditorStore.getState().tabs[SPACE].tabs[0];
    if (tab.data.kind === 'terminal') {
      expect(tab.data.taskCommand).toBe('pi');
      expect(tab.data.initialPrompt).toBeUndefined();
    }
  });

  it('无 agentName 时标题回落 agentId（初版行为）', () => {
    createTaskTerminal(PROJECT_ID, { agentId: 'claude', taskCommand: 'claude hi' });
    const tab = useEditorStore.getState().tabs[SPACE].tabs[0];
    expect(tab.title).toBe('claude');
  });

  it('配额满（MAX_TERMINAL_TABS）时返回 null 且不再建 tab', () => {
    for (let i = 0; i < MAX_TERMINAL_TABS; i++) {
      expect(
        createTaskTerminal(PROJECT_ID, { agentId: 'a', taskCommand: `cmd ${i}` }),
      ).not.toBeNull();
    }
    expect(createTaskTerminal(PROJECT_ID, { agentId: 'a', taskCommand: 'one more' })).toBeNull();
    expect(useEditorStore.getState().tabs[SPACE].tabs).toHaveLength(MAX_TERMINAL_TABS);
  });
});
