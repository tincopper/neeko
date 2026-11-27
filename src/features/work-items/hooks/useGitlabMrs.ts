/**
 * `useGitlabMrs`：GitLab MR 的可用性 + 列表。
 *
 * # 与 `useGithubPrs` 的差异（有意的）
 *
 * | 维度 | GitHub | GitLab |
 * | --- | --- | --- |
 * | 开关 | 有（`neeko.work-items.githubProvider`，默认关） | **无** —— PRD 未要求 GitLab 来源开关，多一个偏好就是多一处会漂移的状态 |
 * | 探测时机 | 面板挂载时 | 面板挂载时（与 GitHub 同档，省一次点击） |
 * | 列表触发 | 用户勾选后 | glab ready 即拉（`currentWorkspaceIsGitlab` 为真时） |
 *
 * 读路径的骨架（去重 / 分槽 / 失败保留 / loading 派生）与 GitHub **同一份**
 * （`useProviderFeed`）；本文件只声明 GitLab 这一档的配置。
 *
 * # 为什么需要 `isGitlabWorkspace`
 *
 * `list_prs_command` 按**仓库** remote 路由 provider。若当前 Workspace 是 GitHub 仓库，
 * 让 GitLab 面板去拉列表会得到 GitHub 的 PR —— 那不是「GitLab 没数据」，而是「拉错了源」。
 * 所以列表请求必须同时满足：glab ready + 当前单元确实是 GitLab 仓库。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { probeGlabCli, type GlabProbe } from '@/features/git';
import { useVisible } from '@/shared/contexts';
import { useActiveWorkspaceSession } from '@/shared/store/workspaceStore';
import { invokeErrorMessage } from '@/shared/utils/invokeError';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { fetchGitlabMrs } from '../providers/gitlabMr';
import type { TaskItem } from '../viewModel';

import { useProviderFeed } from './useProviderFeed';

export type GitlabAvailability = 'checking' | 'ready' | 'blocked';

const FALLBACK_ERROR = 'Failed to load GitLab merge requests';

/**
 * 本 hook 的公开面只有**门控**，没有「为什么没数据」的文案。
 *
 * 不可用原因曾以 `blockedReason` 返回、由 `TasksPanelStatus` 渲染成一条横幅。那条横幅已被
 * 移除（`.trellis/spec/frontend/component-guidelines.md` 判据六：provider 的连接状态归
 * Settings → Integrations，不在看板上占一行固定空间）。留着没人读的字符串只会让下一个人
 * 以为它在渲染 —— 所以一并删掉。
 */
export interface UseGitlabMrsResult {
  /** 门控三态：`checking` / `ready` / `blocked`。消费方只需这一位就能决定“能不能拉”。 */
  availability: GitlabAvailability;
  items: TaskItem[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * @param projectId 当前项目；`null` = 没有项目（不探测、不请求）
 * @param repoLabel MR 的仓库展示标签（空串 = 不知道）
 * @param isGitlabWorkspace 当前单元是否为 GitLab 仓库（由宿主按 `git_info.git_provider` 给出）
 */
export function useGitlabMrs(
  projectId: string | null,
  repoLabel = '',
  isGitlabWorkspace = false,
): UseGitlabMrsResult {
  const session = useActiveWorkspaceSession(projectId as ProjectId | null);
  const [probe, setProbe] = useState<GlabProbe>({ status: 'checking', reason: '' });
  const visible = useVisible();

  useEffect(() => {
    if (projectId === null) return;
    let cancelled = false;
    void probeGlabCli().then((result) => {
      if (!cancelled) setProbe(result);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const slot = session?.key ?? null;
  const ready = isGitlabWorkspace && probe.status === 'ready' && slot !== null;

  const fetchPage = useCallback(async () => {
    if (session === null) return [];
    return fetchGitlabMrs(session, repoLabel);
  }, [session, repoLabel]);

  const feed = useProviderFeed<TaskItem>({
    slot,
    ready,
    visible,
    fetch: fetchPage,
    fallbackError: FALLBACK_ERROR,
    describeError: invokeErrorMessage,
  });

  const availability: GitlabAvailability = projectId === null ? 'blocked' : probe.status;

  return useMemo(
    () => ({
      availability,
      items: feed.items,
      loading: feed.loading,
      error: feed.error,
      refresh: feed.refresh,
    }),
    [availability, feed],
  );
}
