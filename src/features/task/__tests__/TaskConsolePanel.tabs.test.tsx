// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const terminalMocks = vi.hoisted(() => {
  class MockTerminal {
    loadAddon() {}
    open() {}
    write() {}
    reset() {}
    scrollToBottom() {}
    onScroll() {
      return { dispose: () => {} };
    }
    focus() {}
    dispose() {}
    onData() {
      return { dispose: () => {} };
    }
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {}
  }
  class MockFitAddon {
    fit() {}
  }
  class MockWebLinksAddon {}
  return { MockTerminal, MockFitAddon, MockWebLinksAddon };
});

vi.mock('@xterm/xterm', () => ({ Terminal: terminalMocks.MockTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: terminalMocks.MockFitAddon }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: terminalMocks.MockWebLinksAddon }));
vi.mock('../taskRunner', () => ({
  writeTaskInput: vi.fn(),
  startTaskProcess: vi.fn(),
  stopTaskProcess: vi.fn(),
  formatTaskHeader: (cmd: string) => `> ${cmd}\n`,
  formatTaskExit: (code: number) => `[exit ${code}]\n`,
}));
vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({
    config: { terminalFontSize: 13, monoFontFamily: 'mono', fontFamily: 'sans' },
  }),
}));
vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: (selector?: (s: unknown) => unknown) => {
    const state = { activeProject: { id: 'proj-1', path: '/tmp/proj', name: 'proj' } };
    return selector ? selector(state) : state;
  },
}));
vi.mock('@/shared/utils/bottomPanelExclusive', () => ({
  exclusiveOpenTaskConsole: vi.fn(),
  registerTaskConsoleCloser: vi.fn(),
}));

import { useTaskStore } from '@/shared/store/taskStore';
import type { TaskRun } from '@/shared/types/task';

import TaskConsolePanel from '../components/TaskConsolePanel';

function makeRun(overrides: Partial<TaskRun> = {}): TaskRun {
  return {
    id: 'run-1',
    projectId: 'proj-1',
    projectPath: '/tmp/proj',
    configId: 'testcase:run:rust:x',
    name: 'Run test: neeko::parse_simple',
    command: "RUSTC_BOOTSTRAP=1 cargo test 'parse_simple' -- -Z unstable-options --format=json",
    status: 'running',
    processId: 'pty-1',
    output: '',
    exitCode: null,
    startedAt: 1,
    endedAt: null,
    source: 'task',
    ...overrides,
  };
}

beforeEach(() => {
  useTaskStore.setState({
    consolePanelOpen: true,
    consoleSessions: [makeRun()],
    activeConsoleId: 'run-1',
  });
});

describe('TaskConsolePanel — session tab label', () => {
  /**
   * 回归：tab 的悬停标题曾经是 `${name}\n${command}` —— 把整行 shell 命令也摊在标题里，
   * 而 tab 本身只有 160px（`Run test: pkg/math.TestAdd` 被截成无法区分的前缀）。
   */
  it('shows the full session name in the title and never the command', () => {
    render(<TaskConsolePanel />);

    const tab = screen.getByTestId('task-console-tab-run-1');
    // 全名去掉了冗余的 `Run ` 前缀（tab 只放短名，全名靠悬停读全）。
    expect(tab).toHaveAttribute('title', 'test: neeko::parse_simple');
    expect(tab.getAttribute('title')).not.toContain('cargo test');
  });

  it('renders the short projection in the tab body (same as the Debug badge)', () => {
    render(<TaskConsolePanel />);

    const tab = screen.getByTestId('task-console-tab-run-1');
    expect(tab).toHaveTextContent('parse_simple');
    // 短名之外的部分（种类 / crate 作用域）不上 tab。
    expect(tab).not.toHaveTextContent('Run test:');
    expect(tab).not.toHaveTextContent('neeko::');
  });

  it('uses the class-qualified short name for Java sessions', () => {
    useTaskStore.setState({
      consoleSessions: [
        makeRun({
          name: 'Run test: com.tomgs.algorithm.array.ArrayTest#test1',
          command: 'java -cp target com.tomgs.algorithm.array.ArrayTest',
        }),
      ],
    });
    render(<TaskConsolePanel />);

    const tab = screen.getByTestId('task-console-tab-run-1');
    expect(tab).toHaveTextContent('ArrayTest#test1');
    expect(tab).toHaveAttribute('title', 'test: com.tomgs.algorithm.array.ArrayTest#test1');
  });
});
