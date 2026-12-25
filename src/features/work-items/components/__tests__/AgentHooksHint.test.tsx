/**
 * `AgentHooksHint`：hooks 关着且没问过时的**一次性**提示条。
 *
 * 三条行为各自对应一种产品判断：
 * 1. 关着且没问过 ⇒ 出现（否则这条能力永远不可发现）；
 * 2. 已经开着 / 已经问过 ⇒ 不出现（提示条不是常驻广告）；
 * 3. 保存失败 ⇒ **不收起**（假装记住会让用户以为「已经答应过」，下次再问时更困惑）。
 */
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/notification/api/notificationApi', () => ({
  getNotificationSettings: vi.fn(),
  saveNotificationSettings: vi.fn(),
}));

import {
  getNotificationSettings,
  saveNotificationSettings,
} from '@/features/notification/api/notificationApi';
import { useNotificationStore } from '@/shared/store/notificationStore';
import { DEFAULT_NOTIFICATION_SETTINGS } from '@/shared/types/notification';
import { flushMicrotasks } from '@/testing/async';

import AgentHooksHint from '../AgentHooksHint';

const settings = (patch: Partial<typeof DEFAULT_NOTIFICATION_SETTINGS> = {}) => ({
  ...DEFAULT_NOTIFICATION_SETTINGS,
  ...patch,
});

function mount() {
  render(<AgentHooksHint />);
}

describe('AgentHooksHint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationStore.setState({ notifications: [], unreadCount: 0 });
    vi.mocked(saveNotificationSettings).mockResolvedValue(undefined);
  });

  it('hooks 关着且没问过 ⇒ 出现，并说清「读不到什么」', async () => {
    vi.mocked(getNotificationSettings).mockResolvedValue(settings());
    mount();

    await act(async () => {
      await flushMicrotasks();
    });
    const hint = screen.getByTestId('agent-hooks-hint');
    expect(hint).toHaveTextContent('cannot read live status, titles or resume');
    expect(screen.getByRole('button', { name: 'Enable' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument();
  });

  it('已经开着 ⇒ 不出现（不需要劝一个已经开了的人）', async () => {
    vi.mocked(getNotificationSettings).mockResolvedValue(settings({ cliHooks: true }));
    mount();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(getNotificationSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('agent-hooks-hint')).not.toBeInTheDocument();
  });

  it('已经问过（拒绝过）⇒ 不出现，不再打扰', async () => {
    vi.mocked(getNotificationSettings).mockResolvedValue(settings({ cliHooksPrompted: true }));
    mount();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(getNotificationSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('agent-hooks-hint')).not.toBeInTheDocument();
  });

  it('点 Enable ⇒ 同时写「同意」与「问过」，提示条收起', async () => {
    vi.mocked(getNotificationSettings).mockResolvedValue(settings());
    mount();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('agent-hooks-hint');

    await userEvent.click(screen.getByRole('button', { name: 'Enable' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(saveNotificationSettings).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveNotificationSettings).mock.calls[0][0]).toMatchObject({
      cliHooks: true,
      cliHooksPrompted: true,
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.queryByTestId('agent-hooks-hint')).not.toBeInTheDocument();
  });

  it('点 Not now ⇒ 只写「问过」，主开关保持关', async () => {
    vi.mocked(getNotificationSettings).mockResolvedValue(settings());
    mount();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('agent-hooks-hint');

    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(saveNotificationSettings).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveNotificationSettings).mock.calls[0][0]).toMatchObject({
      cliHooks: false,
      cliHooksPrompted: true,
    });
  });

  /** 失败不收起：假装记住会让下一次询问显得「问过了还问」，而实际是没存上。 */
  it('保存失败 ⇒ 提示条留着 + 可见错误', async () => {
    vi.mocked(getNotificationSettings).mockResolvedValue(settings());
    vi.mocked(saveNotificationSettings).mockRejectedValueOnce(new Error('disk'));
    mount();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('agent-hooks-hint');

    await userEvent.click(screen.getByRole('button', { name: 'Enable' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({ type: 'error' });
    expect(screen.getByTestId('agent-hooks-hint')).toBeInTheDocument();
  });
});
