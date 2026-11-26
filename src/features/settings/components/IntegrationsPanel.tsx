import { RefreshCw } from 'lucide-react';
import React, { useCallback, useMemo } from 'react';

import {
  GITHUB_CLI_DOCS_URL,
  GITHUB_CLI_INSTALL_URL,
  GITHUB_CLI_LOGIN_COMMAND,
  GLAB_DOCS_URL,
  GLAB_INSTALL_URL,
  GLAB_LOGIN_COMMAND,
} from '@/features/git';
import { useIntegrations } from '@/features/settings/hooks/useIntegrations';
import { Button, Separator, Switch } from '@/ui';

import { CliSetupHint } from './CliSetupHint';
import { badgeOf, LinearTokenForm, ProviderRow } from './IntegrationProviderRow';

/**
 * Settings → Integrations（**全局**页面，与当前项目无关）。
 *
 * # 为什么没有 `activeProject`
 *
 * 集成是机器/账户级配置：本机装了哪个 CLI、keychain 里存了哪把钥匙。挂上「当前项目」
 * 会让同一个 Provider 在不同项目下显示不同状态，而配置本身并没有变 —— 那是把一个
 * 全局事实伪装成项目属性。项目相关的 PR/MR 查询在 Tasks 面板按 Workspace 进行。
 *
 * # 状态文案的唯一来源
 *
 * 四档（checking / ready / blocked / 未配置）由 `ProviderStatus` 表达，卡片只负责渲染。
 * 每个 Provider 的判据在 `useIntegrations` 里收敛一次，不在卡片里各写一份。
 */
function IntegrationsPanel() {
  const {
    github,
    gitlab,
    linear,
    linearState,
    githubEnabled,
    setGithubEnabled,
    recheck,
    connectLinear,
    disconnectLinear,
  } = useIntegrations();

  const [githubBadge, githubTone] = useMemo(() => badgeOf(github), [github]);
  const [gitlabBadge, gitlabTone] = useMemo(() => badgeOf(gitlab), [gitlab]);
  const [linearBadge, linearTone] = useMemo(() => badgeOf(linear), [linear]);

  const handleDisconnect = useCallback(() => {
    void disconnectLinear();
  }, [disconnectLinear]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-base font-semibold text-text-primary">Integrations</h2>
        <p className="mt-1 text-[0.79em] leading-relaxed text-text-muted">
          Connect the tools that provide work items for Tasks. Connections apply to this machine and
          account, not to a single project.
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="text-[0.72em] font-semibold uppercase tracking-wider text-text-muted">
          Built-in provider
        </h3>
        <ProviderRow
          name="Local Tasks"
          transport="Built in"
          capabilities="Board and list views, stage transitions, assignees, SQLite persistence"
          status={{ status: 'ready', detail: 'Always available' }}
          badge="Built-in"
          tone="muted"
        />
      </div>

      <Separator />

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[0.72em] font-semibold uppercase tracking-wider text-text-muted">
            External providers
          </h3>
          <Button variant="ghost" size="xs" onClick={recheck}>
            <RefreshCw aria-hidden="true" className="size-3.5" />
            Check again
          </Button>
        </div>

        <ProviderRow
          name="GitHub"
          transport="gh CLI"
          capabilities="Pull requests"
          status={github}
          badge={githubBadge}
          tone={githubTone}
          actions={
            <Switch
              aria-label="Enable GitHub pull requests in Tasks"
              checked={githubEnabled}
              disabled={github.status !== 'ready'}
              onCheckedChange={setGithubEnabled}
            />
          }
        >
          <p className="text-[0.75em] leading-relaxed text-text-muted">
            Uses the GitHub CLI account on this machine. Pull requests are read from whichever
            repository a project points at, so a project on a remote host still needs `gh` there.
          </p>
          {github.status === 'ready' ? null : (
            <div className="mt-2 border-t border-border-subtle pt-2">
              <CliSetupHint
                cliName="GitHub CLI (gh)"
                installUrl={GITHUB_CLI_INSTALL_URL}
                docsUrl={GITHUB_CLI_DOCS_URL}
                loginCommand={GITHUB_CLI_LOGIN_COMMAND}
              />
            </div>
          )}
        </ProviderRow>

        <ProviderRow
          name="GitLab"
          transport="glab CLI"
          capabilities="Merge requests"
          status={gitlab}
          badge={gitlabBadge}
          tone={gitlabTone}
        >
          <p className="text-[0.75em] leading-relaxed text-text-muted">
            Neeko reads GitLab credentials from the `glab` CLI, so a GitLab repository needs `glab`
            installed and signed in on whichever host it lives on.
          </p>
          {gitlab.status === 'ready' ? null : (
            <div className="mt-2 border-t border-border-subtle pt-2">
              <CliSetupHint
                cliName="GitLab CLI (glab)"
                installUrl={GLAB_INSTALL_URL}
                docsUrl={GLAB_DOCS_URL}
                loginCommand={GLAB_LOGIN_COMMAND}
              />
            </div>
          )}
        </ProviderRow>

        <ProviderRow
          name="Linear"
          transport="Personal API key"
          capabilities="Issues"
          status={linear}
          badge={linearBadge}
          tone={linearTone}
          actions={
            linearState?.kind === 'connected' ? (
              <Button variant="outline" size="xs" onClick={handleDisconnect}>
                Disconnect
              </Button>
            ) : null
          }
        >
          <LinearTokenForm connectLinear={connectLinear} />
        </ProviderRow>
      </div>

      <p className="text-[0.75em] leading-relaxed text-text-muted">
        More providers will appear here once their connection and data contracts are supported.
      </p>
    </div>
  );
}

export default React.memo(IntegrationsPanel);
