import { fireEvent, render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  openProjectFileMock,
  openExternalReadOnlyFileMock,
  readFileStatMock,
  probeExternalFileMock,
} = vi.hoisted(() => ({
  openProjectFileMock: vi.fn(),
  openExternalReadOnlyFileMock: vi.fn(),
  readFileStatMock: vi.fn(),
  probeExternalFileMock: vi.fn(),
}));

vi.mock('@/features/quick-open/openFile', () => ({
  openProjectFile: openProjectFileMock,
  openExternalReadOnlyFile: openExternalReadOnlyFileMock,
}));

vi.mock('@/features/file/api/fileApi', () => ({
  probeExternalFile: probeExternalFileMock,
  revealInFileManager: vi.fn(),
}));

vi.mock('@/shared/api/fileBytes', () => ({ readFileStat: readFileStatMock }));

vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({
    config: { terminalFontSize: 14, fontFamily: 'monospace' },
  }),
}));

import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import { flushMicrotasks } from '@/testing/async';

import type { ConsoleLine } from '../../types';
import DebugConsolePane from '../DebugConsolePane';

function line(text: string): ConsoleLine {
  return { id: 'c1', kind: 'err', text, projectId: 'p1' as never };
}

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ byProject: {}, activeTeam: null });
  useWorkspaceStore.getState().setActiveWorkspace('p1' as never, null);
  openProjectFileMock.mockResolvedValue(undefined);
  openExternalReadOnlyFileMock.mockResolvedValue(undefined);
  probeExternalFileMock.mockResolvedValue(false);
  readFileStatMock.mockImplementation(async (_workspace: unknown, filePath: string) => {
    if (filePath === 'src/main.rs') return { size: 1, mtimeMs: 0 };
    throw new Error(`not found: ${filePath}`);
  });
});

describe('DebugConsolePane — 路径链接', () => {
  it('校验成功的路径渲染为链接；普通点击不触发，Cmd/Ctrl+点击打开', async () => {
    render(
      <DebugConsolePane
        lines={[line('error at src/main.rs:10')]}
        projectId={'p1' as never}
        projectPath="/repo"
      />,
    );

    await act(async () => {
      await flushMicrotasks();
    });
    const link = screen.getByRole('link', { name: 'src/main.rs:10' });
    expect(link).toBeInTheDocument();

    fireEvent.click(link);
    expect(openProjectFileMock).not.toHaveBeenCalled();

    fireEvent.click(link, { metaKey: true });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(openProjectFileMock).toHaveBeenCalledWith({
      projectId: 'p1',
      filePath: 'src/main.rs',
      line: 10,
      column: undefined,
    });
  });

  it('不存在的路径保持纯文本、不可点击', async () => {
    render(
      <DebugConsolePane
        lines={[line('error at src/missing.ts:1')]}
        projectId={'p1' as never}
        projectPath="/repo"
      />,
    );

    await act(async () => {
      await flushMicrotasks();
    });
    expect(readFileStatMock).toHaveBeenCalled();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('error at src/missing.ts:1')).toBeInTheDocument();
  });

  it('工作区外绝对路径（探测为文件）→ 只读打开外部文件', async () => {
    probeExternalFileMock.mockResolvedValue(true);
    const external = '/opt/homebrew/Cellar/go/1.26.4/libexec/src/testing/testing.go';
    render(
      <DebugConsolePane
        lines={[line(`${external}:1974 +0x3a8`)]}
        projectId={'p1' as never}
        projectPath="/repo"
      />,
    );

    await act(async () => {
      await flushMicrotasks();
    });
    const link = screen.getByRole('link', { name: `${external}:1974` });
    fireEvent.click(link, { metaKey: true });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(openExternalReadOnlyFileMock).toHaveBeenCalledWith({
      projectId: 'p1',
      filePath: external,
      line: 1974,
      column: undefined,
    });
    expect(openProjectFileMock).not.toHaveBeenCalled();
  });

  it('无 projectId 时不解析链接', () => {
    render(
      <DebugConsolePane
        lines={[line('error at src/main.rs:10')]}
        projectId={null}
        projectPath="/repo"
      />,
    );

    expect(readFileStatMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
