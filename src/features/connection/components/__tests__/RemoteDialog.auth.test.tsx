/**
 * `RemoteDialog` 的 B2 回归：向**已有服务器**添加项目时，凭据必须从
 * `projectStore.projects[].environment.auth` 取。
 *
 * 事故形态：`getCurrentAuth()` 的 `selectedServer` 分支只查 `existingEntryAuth`
 * （= 内存 `remoteAuthStore`），而它唯一的填充点是同一次会话的 `handleEntryAdd`。
 * 重启后该表为空 ⇒ 点 SSH 分组头的「+」永远报 `Credentials are required`，
 * 且路径自动补全也一并失效（它同样依赖 `getCurrentAuth()`）。
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import type { AuthMethod, Project } from '@/shared/types';
import { remoteConnectionKey } from '@/shared/utils/connectionIdentity';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({
    agents: [],
    config: { customIdes: [], ideCommandOverrides: {} },
  }),
}));

import { RemoteDialog } from '../RemoteDialog';

const CONNECTION_KEY = remoteConnectionKey({ host: 'box.example.com', port: 22, username: 'dev' });

function remoteProject(auth: AuthMethod): Project {
  return {
    id: 'p1' as ProjectId,
    name: 'worker',
    path: '/srv/worker',
    environment: { type: 'Remote', host: 'box.example.com', port: 22, username: 'dev', auth },
  } as unknown as Project;
}

function seed(auth: AuthMethod): void {
  const project = remoteProject(auth);
  useProjectStore.setState({
    projects: [project],
    activeProjectId: project.id,
    activeProject: project,
  });
}

/** 让 `list_remote_directories` 返回一个目录（证明补全真的带着凭据发出了请求）。 */
function mockRemoteCalls(): void {
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'list_remote_directories') return ['app'];
    return undefined;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useProjectStore.setState({ projects: [], activeProjectId: null, activeProject: null });
});

describe('RemoteDialog · 已有服务器的凭据取自 environment.auth（B2）', () => {
  it('重启后（没有任何内存凭据表）仍能带上 environment.auth 做路径补全', async () => {
    vi.useFakeTimers();
    seed({ KeyFile: '/home/dev/.ssh/id_ed25519' });
    mockRemoteCalls();

    render(
      <RemoteDialog
        isOpen
        onClose={vi.fn()}
        onAdd={vi.fn()}
        addProjectMode
        selectedConnectionKey={CONNECTION_KEY}
      />,
    );

    // 进入 add-project 步骤后输入路径 → 补全请求必须带上 environment.auth。
    // 连接身份由 mount effect 的 Promise.resolve().then 落地，先冲刷微任务。
    await act(async () => {
      await flushMicrotasks();
    });
    const input = screen.getByPlaceholderText('/home/user/my-project');
    fireEvent.change(input, { target: { value: '/home/dev/' } });

    // 补全请求有 400ms debounce：推进假时钟到它落地。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(invokeMock).toHaveBeenCalledWith(
      'list_remote_directories',
      expect.objectContaining({
        host: 'box.example.com',
        port: 22,
        username: 'dev',
        auth: { KeyFile: '/home/dev/.ssh/id_ed25519' },
      }),
    );
  });

  it('environment.auth 为 Unset 时不发补全请求（缺凭据是合法状态，不是空密码）', async () => {
    vi.useFakeTimers();
    seed('Unset');
    mockRemoteCalls();

    render(
      <RemoteDialog
        isOpen
        onClose={vi.fn()}
        onAdd={vi.fn()}
        addProjectMode
        selectedConnectionKey={CONNECTION_KEY}
      />,
    );

    // 对话框进入 add-project 步骤（路径输入框出现），输入路径后仍不得发列目录请求
    const input = screen.getByPlaceholderText('/home/user/my-project');
    fireEvent.change(input, { target: { value: '/home/dev/' } });
    // 防抖 400ms：推进假时钟到「无任何待执行定时器」，证明不是「还没到点」。
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(invokeMock).not.toHaveBeenCalledWith('list_remote_directories', expect.anything());
  });
});

/**
 * 「记住凭据」是**服务器级**策略，不是单项目级。
 *
 * 事故形态：向已有服务器添加项目时 `rememberCredentials` 传 `undefined`，而后端
 * `unwrap_or(false)` 把它当「不记住」⇒ 一个本来记住凭据的服务器，只要用「+」加一个
 * 项目，新项目的凭据就在落盘时静默降级为 `Unset`：下次重启要重输，且没有任何提示。
 */
describe('RemoteDialog · 已有服务器沿用它的「记住凭据」策略', () => {
  async function addProjectToExistingServer(remember: boolean): Promise<void> {
    const project = { ...remoteProject({ Password: 'secret' }), remember_credentials: remember };
    useProjectStore.setState({
      projects: [project],
      activeProjectId: project.id,
      activeProject: project,
    });
    mockRemoteCalls();

    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(
      <RemoteDialog
        isOpen
        onClose={vi.fn()}
        onAdd={onAdd}
        addProjectMode
        selectedConnectionKey={CONNECTION_KEY}
      />,
    );

    await act(async () => {
      await flushMicrotasks();
    });
    const pathInput = screen.getByPlaceholderText('/home/user/my-project');
    fireEvent.change(pathInput, { target: { value: '/srv/worker-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(onAdd).toHaveBeenCalledTimes(1);
    return onAdd.mock.calls[0][0];
  }

  it('服务器记着凭据 ⇒ 新项目也记着（不静默降级）', async () => {
    const input = await addProjectToExistingServer(true);
    expect(input.rememberCredentials).toBe(true);
  });

  it('服务器没记凭据 ⇒ 新项目也不记（不擅自升级为明文落盘）', async () => {
    const input = await addProjectToExistingServer(false);
    expect(input.rememberCredentials).toBe(false);
  });
});
