import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const focusMock = vi.hoisted(() => vi.fn());
const strategy = vi.hoisted(() => ({
  cacheKey: 'ck',
  cache: new Map([['ck', { term: { focus: focusMock }, sessionId: 'pty-1', element: null }]]),
}));

vi.mock('../../strategies', () => ({
  useTerminalStrategy: () => strategy,
}));

vi.mock('../TerminalViewBase', () => ({ default: () => null }));

vi.mock('@/shared/contexts', () => ({
  useEditorContext: () => ({ activeTabId: 't1', tabs: [] }),
  useAppContext: () => ({ config: {}, showToast: vi.fn() }),
}));

import { useEditorStore } from '@/shared/store/editorStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import TerminalView from '../TerminalView';

const WS = WorkspaceSession.of('p1', null);
const KEY = WS.key;

function seedTerminalTab(): void {
  useEditorStore.setState({
    tabs: {
      [KEY]: {
        tabs: [
          {
            id: 't1',
            scope: { kind: 'workspace', session: WS },
            title: 'Terminal',
            data: { kind: 'terminal', agentId: null },
          },
        ],
      },
    },
    editorLayout: {},
    lastTabActivation: null,
  });
}

describe('TerminalView — 激活时聚焦', () => {
  beforeEach(() => {
    focusMock.mockReset();
    seedTerminalTab();
  });

  /**
   * 已经挂在屏幕上的终端（分屏 / pinned / 中心与右栏同时可见）不会重挂载，
   * 因而不会走 attach 的首次 focus；切回终端时键盘焦点必须跟过来。
   *
   * 变异验证：删掉 TerminalView 的 activation focus effect → 本用例红。
   */
  it('聚焦 xterm when its tab becomes the active one', () => {
    useEditorStore.setState({ lastTabActivation: { tabKey: KEY, tabId: 't1' } });

    render(<TerminalView paneId="p1" tabSpaceKey={KEY} />);

    expect(focusMock).toHaveBeenCalledTimes(1);
  });

  it('does not steal focus when another tab is active', () => {
    useEditorStore.setState({ lastTabActivation: { tabKey: KEY, tabId: 'other' } });

    render(<TerminalView paneId="p1" tabSpaceKey={KEY} />);

    expect(focusMock).not.toHaveBeenCalled();
  });
});
