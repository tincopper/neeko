/**
 * `useGithubPrs`：GitHub PR provider 的读面（**可用性 + 开关 + 列表**）。
 *
 * # 三件事为什么在同一个 hook 里
 *
 * 「能不能拉」（`gh` 装没装 / 登录没登录）、「用户要不要拉」（本地偏好）、「拉了些什么」
 * 是**同一条**因果链：只有前两个都成立才会发请求。拆成三个 hook 会让调用方自己拼这条链
 * （然后必然有一处拼错，比如「不可用也发请求」或「勾了就无条件重拉」）。
 *
 * # 读路径的骨架不在本文件
 *
 * 去重 / 按 Workspace 分槽 / 失败保留旧列表 / `loading` 与 `error` 的派生规则住在
 * `useProviderFeed`（三个 provider 共用一份）。本文件只声明「GitHub 这一档的配置」：
 * 槽位 = `WorkspaceSession#key`、就绪 = 开关 + 探测 ready。
 *
 * # 开关关掉**不清缓存**
 *
 * 再勾回来时直接显示上一次的结果，不重新 `list_prs`（每次勾选都打一次 `gh` 是几百毫秒的
 * 外部进程）。要新数据是**显式动作** —— 面板的刷新按钮（`refresh()`），它自增代数绕过
 * 去重。换 workspace（切项目 / 切 worktree）则必然重拉：槽位不匹配即视为「还没有结果」。
 *
 * # gh 探测在挂载时做一次，不在勾选时做
 *
 * 勾选框必须**先**知道自己能不能勾（不可用时要 disabled + 原因），所以探测不能等到用户点。
 * 代价是每次面板挂载起两个 CLI 进程（与旧 `PullRequestsPanel` 同档），且不随环境变化刷新
 * —— 用户装好 `gh` 后重开面板即可。为了省这两次进程把它做成「点一下才知道不行」，是拿
 * 真话换延迟。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { GITHUB_CLI_CHECKING_REASON, probeGithubCli, type GithubCliProbe } from '@/features/git';
import { useVisible } from '@/shared/contexts';
import { useGithubProviderPreference } from '@/shared/hooks/useGithubProviderPreference';
import { useActiveWorkspaceSession } from '@/shared/store/workspaceStore';
import { invokeErrorMessage } from '@/shared/utils/invokeError';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { fetchGithubPrs } from '../providers/githubPr';
import type { TaskItem } from '../viewModel';

import { useProviderFeed } from './useProviderFeed';

/** `gh` 的三态：`checking` 不是 `blocked` —— 前者是「还不知道」，后者是「确定不行」。 */
export type GithubAvailability = 'checking' | 'ready' | 'blocked';

/** 探测结果。`blocked` 必须带原因：一个沉默的 disabled 勾选框等同于坏了。 */
type GhProbe = { status: 'checking' } | GithubCliProbe;

const NO_PROJECT_REASON = 'No active project';
const FALLBACK_ERROR = 'Failed to load GitHub PRs';

/**
 * 探一次 `gh` 的能力。
 *
 * **失败按「不可用」处理**：`probeGithubCli` 内部已把抛错归到 `blocked`。把失败当「已登录」
 * 会让面板在每次勾选时弹一个后端错误，用户还以为是自己配错了。
 */
async function probeGh(): Promise<GhProbe> {
  return probeGithubCli();
}

export interface UseGithubPrsResult {
  /** 用户的偏好（默认 `false`，design §8.3）。 */
  enabled: boolean;
  /** 勾选 / 取消：立即生效并落 localStorage（写失败静默，见 `workItemsProviderPreference`）。 */
  setEnabled: (next: boolean) => void;
  availability: GithubAvailability;
  /** 勾选框为什么不可用（`null` = 可用 / 已就绪）。 */
  blockedReason: string | null;
  /** 真正可以混入看板的条目（未启用 / 不可用 / 属于别的 workspace 时是空数组）。 */
  items: TaskItem[];
  loading: boolean;
  /** 读失败原因（可读句子）；`items` 保留上一次成功的结果。 */
  error: string | null;
  /** 显式重拉（面板刷新按钮）：绕过「已拉过就不拉」的去重。 */
  refresh: () => void;
}

export function useGithubPrs(projectId: string | null, repoLabel = ''): UseGithubPrsResult {
  /**
   * `as ProjectId` 是**收回品牌**而不是重新铸造：面板的 `projectId` 来自
   * `useProjectStore.activeProjectId`，本来就是 `ProjectId`，只是在面板边界被放宽成 string
   * （面板不认识项目 store）。与 `WorkItemRunsSection` 同一处处理。
   */
  const session = useActiveWorkspaceSession(projectId as ProjectId | null);

  const { enabled, setEnabled } = useGithubProviderPreference();
  const [probe, setProbe] = useState<GhProbe>({ status: 'checking' });
  const visible = useVisible();

  useEffect(() => {
    // 没有绑定项目 = 没有仓库可查：不必为两个用不上的 CLI 进程买单。
    if (projectId === null) return;
    let cancelled = false;
    // 探测结果是**这台机器**的事实（装没装、登录没登录），与哪个项目无关 —— 所以切项目时
    // 不回退到 `checking`（那会让勾选框闪一下灰，而答案其实没变）。
    void probeGh().then((result) => {
      if (cancelled) return;
      setProbe(result);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const slot = session?.key ?? null;
  const ready = enabled && probe.status === 'ready' && slot !== null;

  // `repoLabel` 是 fetch 的入参：它的身份必须稳定，否则每次 render 都换新 fetch ⇒ effect 重跑。
  const fetchPage = useCallback(async () => {
    if (session === null) return [];
    return fetchGithubPrs(session, repoLabel);
  }, [session, repoLabel]);

  const feed = useProviderFeed<TaskItem>({
    slot,
    ready,
    visible,
    fetch: fetchPage,
    fallbackError: FALLBACK_ERROR,
    describeError: invokeErrorMessage,
  });

  const availability: GithubAvailability = projectId === null ? 'blocked' : probe.status;
  const blockedReason =
    projectId === null
      ? NO_PROJECT_REASON
      : probe.status === 'blocked'
        ? probe.reason
        : probe.status === 'checking'
          ? GITHUB_CLI_CHECKING_REASON
          : null;

  return useMemo(
    () => ({
      enabled,
      setEnabled,
      availability,
      blockedReason,
      items: feed.items,
      loading: feed.loading,
      error: feed.error,
      refresh: feed.refresh,
    }),
    [enabled, setEnabled, availability, blockedReason, feed],
  );
}
