/**
 * `AgentHooksSettingsSection` 关键行为：加载渲染、主开关读现值后合并写入（不吃别人的改动）、
 * 失败回滚磁盘现值、以及主开关驱动 `CliHooksSection` 同步文件面。
 *
 * 为什么单开一个用例文件：这块设置从 Notifications 搬到 Agents 之后，它的**持久化责任**
 * 换了个父组件（`NotificationSettingsSection` → 本组件）。文件面同步（`applyCliHooks`）
 * 与逐 CLI 覆盖仍然只在 `CliHooksSection` 里，两者的契约没有变 —— 变的是谁提供 master。
 */
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/notification/api/notificationApi', () => ({
  getNotificationSettings: vi.fn(),
  saveNotificationSettings: vi.fn(),
  sendTestNotification: vi.fn(),
  applyCliHooks: vi.fn(),
  getCliHookStatus: vi.fn(),
}));

vi.mock('@/features/settings/api/settingsApi', () => ({
  loadConfig: vi.fn(),
  saveConfig: vi.fn(),
}));
vi.mock('@/features/session/api/sessionApi', () => ({
  patchConfig: vi.fn(),
}));

import {
  applyCliHooks,
  getCliHookStatus,
  getNotificationSettings,
  saveNotificationSettings,
} from '@/features/notification/api/notificationApi';
import { loadConfig, saveConfig } from '@/features/settings/api/settingsApi';
import { useNotificationStore } from '@/shared/store/notificationStore';
import { DEFAULT_NOTIFICATION_SETTINGS } from '@/shared/types/notification';
import type { HookInstallStatus } from '@/shared/types/notification';
import { flushMicrotasks } from '@/testing/async';

import AgentHooksSettingsSection from '../AgentHooksSettingsSection';

function latestNotification() {
  return useNotificationStore.getState().notifications[0];
}

const HOOK_ROWS: HookInstallStatus[] = [
  {
    source: 'pi',
    path: '/x/neeko-status.ts',
    selfSupplied: false,
    installed: false,
    versionCurrent: false,
    trusted: null,
  },
];

const MASTER = 'Notify agents launched in my terminal';

function setup() {
  vi.mocked(getNotificationSettings).mockResolvedValue({ ...DEFAULT_NOTIFICATION_SETTINGS });
  vi.mocked(saveNotificationSettings).mockResolvedValue(undefined);
  vi.mocked(applyCliHooks).mockResolvedValue([]);
  vi.mocked(getCliHookStatus).mockResolvedValue(HOOK_ROWS);
  vi.mocked(loadConfig).mockResolvedValue({});
  vi.mocked(saveConfig).mockResolvedValue(undefined);
}

async function renderLoaded() {
  render(<AgentHooksSettingsSection />);
  await act(async () => {
    await flushMicrotasks();
  });
  screen.getByRole('switch', { name: MASTER });
}

describe('AgentHooksSettingsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationStore.setState({ notifications: [], unreadCount: 0 });
    setup();
  });

  it('加载后渲染主开关与逐 CLI 行', async () => {
    await renderLoaded();
    expect(screen.getByRole('switch', { name: MASTER })).toBeInTheDocument();
    // 主开关关着 ⇒ 逐 CLI 行不渲染（此时它们没有意义）。
    expect(screen.queryByRole('switch', { name: 'Install hook for pi' })).not.toBeInTheDocument();
  });

  /** 主开关：先持久化意图，再由 `CliHooksSection` 同步文件面（顺序即收敛方向）。 */
  it('chains applyCliHooks after persisting the master switch', async () => {
    await renderLoaded();
    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: MASTER }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(saveNotificationSettings).toHaveBeenCalledTimes(1);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(applyCliHooks).toHaveBeenCalledWith(true, ['pi']);
  });

  /**
   * **写入必须基于磁盘现值**，不是挂载时的快照。
   *
   * `saveNotificationSettings` 是整份 load-modify-save：拿旧快照当基线，会把期间别的
   * 面板（通知分区）改过的键吃掉 —— 表现是「刚改的设置被吞掉」，而没有任何报错。
   */
  it('merges onto the value read inside the write gate, not the mount snapshot', async () => {
    await renderLoaded();
    // 挂载后、点击前，别处把事件覆盖改了。
    vi.mocked(getNotificationSettings).mockResolvedValueOnce({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      eventOverrides: { 'agent.turn_completed': false },
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: MASTER }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(saveNotificationSettings).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveNotificationSettings).mock.calls[0][0]).toMatchObject({
      cliHooks: true,
      eventOverrides: { 'agent.turn_completed': false },
    });
  });

  it('rolls back to the persisted value when saving fails', async () => {
    await renderLoaded();
    const user = userEvent.setup();
    vi.mocked(saveNotificationSettings).mockRejectedValueOnce(new Error('disk'));
    vi.mocked(getNotificationSettings).mockResolvedValueOnce({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      cliHooks: false,
    });

    await user.click(screen.getByRole('switch', { name: MASTER }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByRole('switch', { name: MASTER })).toHaveAttribute('data-state', 'unchecked');
    expect(latestNotification()).toMatchObject({ type: 'error' });
  });
});
