// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  closeTabMock,
  clearProjectTabsMock,
  moveTabSpaceMock,
  closeSessionMock,
  detachSessionMock,
} = vi.hoisted(() => ({
  closeTabMock: vi.fn(),
  clearProjectTabsMock: vi.fn(),
  moveTabSpaceMock: vi.fn(),
  closeSessionMock: vi.fn().mockResolvedValue(undefined),
  detachSessionMock: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../api/terminalApi', () => ({
  closeTerminalSession: closeSessionMock,
  detachTerminalSession: detachSessionMock,
  resizeTerminal: vi.fn(),
}));

vi.mock('../../../agent/api/agentApi', () => ({
  getAgent: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/shared/store/editorStore', () => ({
  useEditorStore: {
    getState: () => ({
      closeTab: closeTabMock,
      clearProjectTabs: clearProjectTabsMock,
      moveTabSpace: moveTabSpaceMock,
      tabs: {
        'proj-1\u0000': {
          tabs: [
            { id: 'tab_a', data: { kind: 'terminal' } },
            { id: 'tab_b', data: { kind: 'file' } },
          ],
        },
      },
    }),
  },
}));

import { useProjectStore } from '@/shared/store/projectStore';
import type { Project } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { terminalAddress } from '../terminalAddress';
import {
  remoteRebuildCallbacks,
  remoteTerminalCache,
  terminalCache,
  terminalRebuildCallbacks,
  wslRebuildCallbacks,
  wslTerminalCache,
} from '../terminalCache';
import {
  cleanupTerminalsForTab,
  cleanupTerminalsForTabKey,
  closeAllEditorTabs,
  closeEditorTab,
  moveWorkspaceTabs,
} from '../terminalTabCleanup';

function makeEntry(sessionId: string | null): never {
  return {
    sessionId,
    term: { dispose: vi.fn() },
    unlisten: null,
    unlistenOutput: null,
    unlistenClosed: null,
    inputController: null,
  } as never;
}

const main = WorkspaceSession.of('proj-1', null);
const wt = WorkspaceSession.of('proj-1', '/wt');

describe('terminalTabCleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    terminalCache.clear();
    wslTerminalCache.clear();
    remoteTerminalCache.clear();
    terminalRebuildCallbacks.clear();
    wslRebuildCallbacks.clear();
    remoteRebuildCallbacks.clear();
    useProjectStore.setState({
      projects: [{ id: 'proj-1', environment: { type: 'Local' } } as unknown as Project],
      activeProject: null,
    });
  });

  it('cleanupTerminalsForTab 只销毁该 tab 的键（含多 pane），不动同 session 其它 tab', () => {
    terminalCache.set(terminalAddress(main, 'tab_a', 'p1'), makeEntry('s1'));
    terminalCache.set(terminalAddress(main, 'tab_a', 'p2'), makeEntry('s2'));
    terminalCache.set(terminalAddress(main, 'tab_b', 'p1'), makeEntry('s3'));

    cleanupTerminalsForTab(main.key, 'tab_a');

    expect(terminalCache.has(terminalAddress(main, 'tab_a', 'p1'))).toBe(false);
    expect(terminalCache.has(terminalAddress(main, 'tab_a', 'p2'))).toBe(false);
    expect(terminalCache.has(terminalAddress(main, 'tab_b', 'p1'))).toBe(true);
  });

  it('cleanupTerminalsForTabKey 只销毁该 workspace 单元（worktree 不波及其它单元）', () => {
    terminalCache.set(terminalAddress(wt, 'tab_a', 'p1'), makeEntry('s-wt'));
    terminalCache.set(terminalAddress(main, 'tab_a', 'p1'), makeEntry('s-main'));

    cleanupTerminalsForTabKey(wt.key);

    expect(terminalCache.has(terminalAddress(wt, 'tab_a', 'p1'))).toBe(false);
    expect(terminalCache.has(terminalAddress(main, 'tab_a', 'p1'))).toBe(true);
  });

  it('closeEditorTab 先清缓存再关 tab', () => {
    terminalCache.set(terminalAddress(main, 'tab_a', 'p1'), makeEntry('s1'));

    closeEditorTab(main.key, 'tab_a');

    expect(terminalCache.has(terminalAddress(main, 'tab_a', 'p1'))).toBe(false);
    expect(closeTabMock).toHaveBeenCalledWith(main.key, 'tab_a');
  });

  it('keepSession ⇒ 每个 pane 的 drain 都切分离态，进程不结束', () => {
    terminalCache.set(terminalAddress(main, 'tab_a', 'p1'), makeEntry('s1'));
    terminalCache.set(terminalAddress(main, 'tab_a', 'p2'), makeEntry('s2'));

    closeEditorTab(main.key, 'tab_a', { keepSession: true });

    // 一个 tab 可以拆成多 pane、各自一条 PTY —— 这正是「分离态只能在缓存层切」的理由：
    // 编排层只看到 `tab.data.ptySessionId` 一个 id，漏掉的那个 pane 会照常背压、冻住。
    expect(detachSessionMock).toHaveBeenCalledWith('s1', true);
    expect(detachSessionMock).toHaveBeenCalledWith('s2', true);
    expect(closeSessionMock).not.toHaveBeenCalled();
    expect(closeTabMock).toHaveBeenCalledWith(main.key, 'tab_a');
  });

  it('closeAllEditorTabs 清理每个 terminal tab 并 clearProjectTabs', () => {
    terminalCache.set(terminalAddress(main, 'tab_a', 'p1'), makeEntry('s1'));

    closeAllEditorTabs(main.key);

    expect(terminalCache.has(terminalAddress(main, 'tab_a', 'p1'))).toBe(false);
    expect(clearProjectTabsMock).toHaveBeenCalledWith(main.key);
  });
});

describe('terminalTabCleanup — 单元改名：缓存与 tab 空间一起搬到新 key', () => {
  const renamed = WorkspaceSession.of('proj-1', '/wt-renamed');

  beforeEach(() => {
    vi.clearAllMocks();
    terminalCache.clear();
    wslTerminalCache.clear();
    remoteTerminalCache.clear();
    terminalRebuildCallbacks.clear();
    wslRebuildCallbacks.clear();
    remoteRebuildCallbacks.clear();
  });

  /**
   * 只搬该单元的键（tab / pane 分量不变），三个后端都要搬。
   *
   * 视图重建时按新 key 查缓存 —— 不搬就会**新建 PTY**：旧进程变成看不见的泄漏，
   * agent 会话被复制一份（用户视角是「改了名之后多了一个会话」）。
   */
  it('三个后端的缓存键都搬到新前缀（其余键不动）', () => {
    terminalCache.set(terminalAddress(wt, 'tab_a', 'p1'), makeEntry('s-local'));
    wslTerminalCache.set(terminalAddress(wt, 'tab_a', 'p2'), makeEntry('s-wsl'));
    remoteTerminalCache.set(terminalAddress(wt, 'tab_b', 'p1'), makeEntry('s-remote'));
    terminalCache.set(terminalAddress(main, 'tab_a', 'p1'), makeEntry('s-main'));

    moveWorkspaceTabs(wt.key, renamed.key);

    expect(terminalCache.has(terminalAddress(wt, 'tab_a', 'p1'))).toBe(false);
    expect(terminalCache.get(terminalAddress(renamed, 'tab_a', 'p1'))?.sessionId).toBe('s-local');
    expect(wslTerminalCache.get(terminalAddress(renamed, 'tab_a', 'p2'))?.sessionId).toBe('s-wsl');
    expect(remoteTerminalCache.get(terminalAddress(renamed, 'tab_b', 'p1'))?.sessionId).toBe(
      's-remote',
    );
    // 兄弟单元（主仓）一条不动
    expect(terminalCache.get(terminalAddress(main, 'tab_a', 'p1'))?.sessionId).toBe('s-main');
    expect(moveTabSpaceMock).toHaveBeenCalledWith(wt.key, renamed.key);
  });

  it('重建回调也搬到新键（否则新键下的自愈重建永远不触发）', () => {
    const rebuild = vi.fn();
    terminalRebuildCallbacks.set(terminalAddress(wt, 'tab_a', 'p1'), rebuild);
    wslRebuildCallbacks.set(terminalAddress(wt, 'tab_b', 'p1'), rebuild);

    moveWorkspaceTabs(wt.key, renamed.key);

    expect(terminalRebuildCallbacks.has(terminalAddress(wt, 'tab_a', 'p1'))).toBe(false);
    expect(terminalRebuildCallbacks.get(terminalAddress(renamed, 'tab_a', 'p1'))).toBe(rebuild);
    expect(wslRebuildCallbacks.get(terminalAddress(renamed, 'tab_b', 'p1'))).toBe(rebuild);
  });

  it('目标键已存在条目 ⇒ 保留既有条目并 warn（正常路径不可能发生）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    terminalCache.set(terminalAddress(wt, 'tab_a', 'p1'), makeEntry('s-old'));
    terminalCache.set(terminalAddress(renamed, 'tab_a', 'p1'), makeEntry('s-existing'));

    moveWorkspaceTabs(wt.key, renamed.key);

    expect(terminalCache.get(terminalAddress(renamed, 'tab_a', 'p1'))?.sessionId).toBe(
      's-existing',
    );
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
