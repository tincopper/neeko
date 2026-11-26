/**
 * Integrations 页的 Provider 状态组合（全局，与项目无关）。
 *
 * # 为什么不在组件里各自 useEffect 探测
 *
 * 页面有 4 个 Provider、每个都有「检查中/可用/不可用」，加上 GitLab 与 Linear 的重新检查
 * 按钮。把探测分散到每个卡片里，会让「点一次 Check again」只刷新自己那一张卡，
 * 而用户预期是「这一屏现在是不是最新的」。所以探测与刷新收敛在本 hook，
 * 卡片只渲染传下去的状态。
 *
 * # 为什么没有 activeProject
 *
 * Integrations 是**机器/账户级**设置（PRD R1）。GitHub/GitLab 探测的是本机 CLI，
 * Linear 探测的是 keychain 里那把钥匙 —— 三者都与「当前打开哪个项目」无关。
 * 项目相关的 PR 查询留在 Tasks 面板。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  GLAB_CHECKING_REASON,
  GITHUB_CLI_CHECKING_REASON,
  probeGlabCli,
  probeGithubCli,
  type GithubCliProbe,
} from '@/features/git';
import { linearConnect, linearDisconnect, linearStatus } from '@/shared/api/integrationsApi';
import { useGithubProviderPreference } from '@/shared/hooks/useGithubProviderPreference';
import type { IntegrationState, ProviderStatus } from '@/shared/types';
import { invokeErrorMessage } from '@/shared/utils/invokeError';
import { providerStatusOf } from '@/shared/utils/providerStatus';

export interface IntegrationsState {
  github: ProviderStatus;
  gitlab: ProviderStatus;
  linear: ProviderStatus;
  /** Linear 的原始状态（`Connected` 需要显示账户名，`ProviderStatus` 已折叠了它）。 */
  linearState: IntegrationState | null;
  githubEnabled: boolean;
  setGithubEnabled: (enabled: boolean) => void;
  /** 重新探测全部 Provider（GitHub / GitLab / Linear）。 */
  recheck: () => void;
  /** 提交 Linear API Key；成功后清空调用方输入。 */
  connectLinear: (apiKey: string) => Promise<IntegrationState>;
  disconnectLinear: () => Promise<IntegrationState>;
}

const CHECKING: ProviderStatus = { status: 'checking', reason: 'Checking…' };

/** GitHub 探测结果 → 统一状态。 */
function githubStatusOf(probe: GithubCliProbe): ProviderStatus {
  return probe.status === 'ready'
    ? { status: 'ready', detail: null }
    : { status: 'blocked', reason: probe.reason ?? 'GitHub CLI is unavailable' };
}

/** GitLab 探测结果 → 统一状态。 */
function gitlabStatusOf(probe: Awaited<ReturnType<typeof probeGlabCli>>): ProviderStatus {
  return probe.status === 'ready'
    ? { status: 'ready', detail: null }
    : { status: 'blocked', reason: probe.reason ?? 'GitLab CLI is unavailable' };
}

export function useIntegrations(): IntegrationsState {
  const { enabled: githubEnabled, setEnabled: setGithubEnabled } = useGithubProviderPreference();
  const [github, setGithub] = useState<ProviderStatus>({
    status: 'checking',
    reason: GITHUB_CLI_CHECKING_REASON,
  });
  const [gitlab, setGitlab] = useState<ProviderStatus>({
    status: 'checking',
    reason: GLAB_CHECKING_REASON,
  });
  const [linearState, setLinearState] = useState<IntegrationState | null>(null);
  /** 重新探测的代数：自增即让两个 effect 重跑。 */
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void probeGithubCli().then((probe) => {
      if (!cancelled) setGithub(githubStatusOf(probe));
    });
    return () => {
      cancelled = true;
    };
  }, [epoch]);

  useEffect(() => {
    let cancelled = false;
    void probeGlabCli().then((probe) => {
      if (!cancelled) setGitlab(gitlabStatusOf(probe));
    });
    return () => {
      cancelled = true;
    };
  }, [epoch]);

  useEffect(() => {
    let cancelled = false;
    // `Promise.resolve(...)` 不是多余的：命令未注册（旧版后端 / 未 mock 的测试环境）时
    // `invoke` 可能给出非 Promise 值。页面必须渲染「不可用」，而不是在 `.then` 上抛错。
    Promise.resolve(linearStatus())
      .then((state) => {
        if (!cancelled) setLinearState(state);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLinearState({
          kind: 'error',
          message: invokeErrorMessage(err, 'Could not read the Linear connection'),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [epoch]);

  const recheck = useCallback(() => {
    setGithub({ status: 'checking', reason: GITHUB_CLI_CHECKING_REASON });
    setGitlab({ status: 'checking', reason: GLAB_CHECKING_REASON });
    setEpoch((current) => current + 1);
  }, []);

  const connectLinear = useCallback(async (apiKey: string) => {
    const state = await linearConnect(apiKey);
    setLinearState(state);
    return state;
  }, []);

  const disconnectLinear = useCallback(async () => {
    const state = await linearDisconnect();
    setLinearState(state);
    return state;
  }, []);

  const linear = useMemo<ProviderStatus>(
    () => (linearState === null ? CHECKING : providerStatusOf(linearState)),
    [linearState],
  );

  return useMemo(
    () => ({
      github,
      gitlab,
      linear,
      linearState,
      githubEnabled,
      setGithubEnabled,
      recheck,
      connectLinear,
      disconnectLinear,
    }),
    [
      github,
      gitlab,
      linear,
      linearState,
      githubEnabled,
      setGithubEnabled,
      recheck,
      connectLinear,
      disconnectLinear,
    ],
  );
}
