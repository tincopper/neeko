/**
 * `IntegrationsPanel`：全局 Provider 列表（与项目无关）。
 *
 * 钉住的五条（每条的反面都是一类真实坏行为）：
 * 1. **不读 projectStore**：改项目不改变页面内容（PRD R1）；
 * 2. 只列 Local / GitHub / GitLab / Linear —— 不出现 Jira、Bitbucket（未实现，不承诺）；
 * 3. blocked 原因可见（不是只挂 title）；
 * 4. GitHub 开关与 Tasks 共用同一偏好 key；
 * 5. Linear token 提交后立即从输入框消失，且页面不渲染密钥。
 */
import { render, screen, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  probeGithubCli: vi.fn(),
  probeGlabCli: vi.fn(),
  linearStatus: vi.fn(),
  linearConnect: vi.fn(),
  linearDisconnect: vi.fn(),
}));

vi.mock('@/features/git', () => ({
  GITHUB_CLI_CHECKING_REASON: 'Checking GitHub CLI (gh)…',
  GLAB_CHECKING_REASON: 'Checking GitLab CLI (glab)…',
  GITHUB_CLI_INSTALL_URL: 'https://cli.github.com/',
  GITHUB_CLI_DOCS_URL: 'https://cli.github.com/manual/',
  GITHUB_CLI_LOGIN_COMMAND: 'gh auth login',
  GLAB_INSTALL_URL: 'https://gitlab.com/gitlab-org/cli#installation',
  GLAB_DOCS_URL: 'https://gitlab.com/gitlab-org/cli',
  GLAB_LOGIN_COMMAND: 'glab auth login',
  probeGithubCli: mocks.probeGithubCli,
  probeGlabCli: mocks.probeGlabCli,
}));

vi.mock('@/features/browser/api/browserApi', () => ({ openInDefaultBrowser: vi.fn() }));

vi.mock('@/shared/api/integrationsApi', () => ({
  linearStatus: mocks.linearStatus,
  linearConnect: mocks.linearConnect,
  linearDisconnect: mocks.linearDisconnect,
}));

import { useProjectStore } from '@/shared/store/projectStore';
import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { flushMicrotasks } from '@/testing/async';
import { createProject } from '@/testing/factories';

import IntegrationsPanel from '../IntegrationsPanel';

/**
 * 面板里嵌了 `CliSetupHint`（走 `useCopyToClipboard` → AppContext），所以整页必须在
 * `AppProvider` 里渲染。这是那条依赖的可见成本，不是测试噪音。
 */
function renderPanel() {
  return render(<IntegrationsPanel />, { wrapper: createAppProviderWrapper() });
}

/** 取某个 provider 那一行（按名字定位，不按索引 —— 加一个 Provider 不该让测试静默取错行）。 */
function providerRow(name: string): HTMLElement {
  // 标题与 `Details` 按钮同属一个 `section`：Testing Library 没有「取最近的祖先容器」查询，
  // 所以用 `within(region)` 从整块里再找按钮，避免 `closest` 这种直接 DOM 访问。
  const row = screen.getByRole('region', { name });
  return row;
}

/** 展开某个 provider 的详情区。 */
async function openDetails(name: string): Promise<void> {
  await userEvent.setup().click(within(providerRow(name)).getByRole('button', { name: 'Details' }));
}

beforeEach(() => {
  window.localStorage.clear();
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.probeGithubCli.mockResolvedValue({ status: 'ready', reason: null });
  mocks.probeGlabCli.mockResolvedValue({ status: 'ready', reason: null });
  mocks.linearStatus.mockResolvedValue({ kind: 'notConfigured', message: 'Not configured' });
  useProjectStore.setState({ projects: [], activeProject: null });
});

describe('IntegrationsPanel', () => {
  it('lists exactly the four supported providers', async () => {
    renderPanel();

    expect(screen.getByRole('heading', { name: 'Integrations' })).toBeInTheDocument();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Local Tasks')).toBeInTheDocument();
    expect(screen.getByText('GitHub')).toBeInTheDocument();
    expect(screen.getByText('GitLab')).toBeInTheDocument();
    expect(screen.getByText('Linear')).toBeInTheDocument();

    // 未实现的 Provider 不能被展示（摆了就是承诺）。
    expect(screen.queryByText('Jira')).not.toBeInTheDocument();
    expect(screen.queryByText('Bitbucket')).not.toBeInTheDocument();
  });

  it('does not read the active project (page is global)', async () => {
    useProjectStore.setState({
      projects: [createProject({ name: 'neeko' })],
      activeProject: createProject({ name: 'neeko', path: '/projects/neeko' }),
    });

    renderPanel();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByText('Local Tasks');

    // 项目名 / 路径 / 仓库绑定都不得出现。
    expect(screen.queryByText(/neeko/)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('/projects/');
    expect(screen.queryByText(/binding/i)).not.toBeInTheDocument();
  });

  it('shows the real blocked reason when the GitHub CLI is unavailable', async () => {
    mocks.probeGithubCli.mockResolvedValue({
      status: 'blocked',
      reason: 'GitHub CLI (gh) is not installed',
    });

    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('GitHub CLI (gh) is not installed')).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: 'Enable GitHub pull requests in Tasks' }),
    ).toBeDisabled();
  });

  it('shows the glab login hint when GitLab CLI is not authenticated', async () => {
    mocks.probeGlabCli.mockResolvedValue({
      status: 'blocked',
      reason: 'GitLab CLI (glab) is not logged in (run: glab auth login)',
    });

    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(
      screen.getByText('GitLab CLI (glab) is not logged in (run: glab auth login)'),
    ).toBeInTheDocument();
  });

  it('toggles the shared Tasks preference key', async () => {
    const user = userEvent.setup();
    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    const toggle = screen.getByRole('switch', {
      name: 'Enable GitHub pull requests in Tasks',
    });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);

    expect(toggle).toBeChecked();
    expect(window.localStorage.getItem('neeko.work-items.githubProvider')).toBe('true');
  });

  it('clears the Linear key input after saving and never renders the key', async () => {
    const user = userEvent.setup();
    mocks.linearConnect.mockResolvedValue({ kind: 'connected', accountLabel: 'Tin' });

    renderPanel();

    await user.click(within(providerRow('Linear')).getByRole('button', { name: 'Details' }));
    const input = screen.getByLabelText('Personal API key');
    await user.type(input, 'lin_api_secret_value');
    expect(input).toHaveValue('lin_api_secret_value');

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(input).toHaveValue('');
    expect(mocks.linearConnect).toHaveBeenCalledWith('lin_api_secret_value');
    // 密钥不得出现在文档里（含成功提示）。
    expect(document.body).not.toHaveTextContent(/lin_api_secret_value/);
  });

  it('keeps the input cleared even when the key is rejected', async () => {
    const user = userEvent.setup();
    mocks.linearConnect.mockResolvedValue({
      kind: 'invalid',
      message: 'Linear API key is invalid or lacks access',
    });

    renderPanel();

    await user.click(within(providerRow('Linear')).getByRole('button', { name: 'Details' }));
    const input = screen.getByLabelText('Personal API key');
    await user.type(input, 'bad-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(input).toHaveValue('');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Linear API key is invalid or lacks access',
    );
    expect(document.body).not.toHaveTextContent('bad-key');
  });

  it('offers official install guidance only when the CLI is unavailable', async () => {
    mocks.probeGithubCli.mockResolvedValue({
      status: 'blocked',
      reason: 'GitHub CLI (gh) is not installed',
    });

    renderPanel();

    await openDetails('GitHub');

    expect(screen.getByText('gh auth login')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /installation guide/i })).toBeInTheDocument();
  });

  it('hides the install guidance once the CLI is ready', async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(within(providerRow('GitHub')).getByRole('button', { name: 'Details' }));

    // ready 时不该再出现安装步骤（那会让已就绪的用户以为还要装）。
    expect(screen.queryByText('gh auth login')).not.toBeInTheDocument();
  });

  it('rechecks all providers when Check again is pressed', async () => {
    const user = userEvent.setup();
    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByText('Local Tasks');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.probeGithubCli).toHaveBeenCalledTimes(1);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.linearStatus).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Check again' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.probeGithubCli).toHaveBeenCalledTimes(2);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.probeGlabCli).toHaveBeenCalledTimes(2);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.linearStatus).toHaveBeenCalledTimes(2);
  });
});
