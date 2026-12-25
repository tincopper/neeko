/**
 * `CliSetupHint`：CLI 安装 / 登录指引。
 *
 * 钉住三条：
 * 1. 安装链接指向**官方**页面（GitHub / GitLab 各一个常量，不在组件里散写）；
 * 2. 登录命令原文可见、可复制 —— Neeko 自己**不执行**它；
 * 3. 点链接走 `openInDefaultBrowser`（Tauri），不是 `<a href>` 裸跳（那会把 webview 带走）。
 */
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const browserApi = vi.hoisted(() => ({ openInDefaultBrowser: vi.fn() }));
vi.mock('@/features/browser/api/browserApi', () => browserApi);

import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { flushMicrotasks } from '@/testing/async';

import { CliSetupHint } from '../CliSetupHint';

/**
 * `CliSetupHint` 走 `useCopyToClipboard`（全仓唯一复制入口，依赖 AppContext 报错）。
 * 所以每个用例都要在 AppProvider 里渲染 —— 这不是测试噪音，是那条依赖的可见成本。
 */
function renderHint(props: React.ComponentProps<typeof CliSetupHint>) {
  return render(<CliSetupHint {...props} />, { wrapper: createAppProviderWrapper() });
}

beforeEach(() => {
  browserApi.openInDefaultBrowser.mockReset();
  browserApi.openInDefaultBrowser.mockResolvedValue(undefined);
});

describe('CliSetupHint', () => {
  const props = {
    cliName: 'GitHub CLI (gh)',
    installUrl: 'https://cli.github.com/',
    docsUrl: 'https://cli.github.com/manual/',
    loginCommand: 'gh auth login',
  };

  it('shows the login command verbatim and the install link', () => {
    renderHint(props);

    expect(screen.getByText('gh auth login')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /installation guide/i })).toBeInTheDocument();
    expect(screen.getByText(/never runs these commands/i)).toBeInTheDocument();
  });

  it('opens the official install page in the default browser', async () => {
    const user = userEvent.setup();
    renderHint(props);

    await user.click(screen.getByRole('button', { name: /installation guide/i }));

    expect(browserApi.openInDefaultBrowser).toHaveBeenCalledWith('https://cli.github.com/');
  });

  it('opens the docs page too', async () => {
    const user = userEvent.setup();
    renderHint(props);

    await user.click(screen.getByRole('button', { name: /^docs$/i }));

    expect(browserApi.openInDefaultBrowser).toHaveBeenCalledWith('https://cli.github.com/manual/');
  });

  it('copies the login command', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderHint(props);
    await user.click(screen.getByRole('button', { name: /copy/i }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(writeText).toHaveBeenCalledWith('gh auth login');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByRole('button', { name: /copied/i })).toBeInTheDocument();
  });

  it('stays silent when the clipboard is unavailable', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () => {
          throw new Error('denied');
        },
      },
    });

    renderHint(props);
    await user.click(screen.getByRole('button', { name: /copy/i }));

    // 没复制成功就不要假装成功（按钮仍是 Copy）。
    expect(screen.getByRole('button', { name: /copy/i })).toBeInTheDocument();
  });
});
