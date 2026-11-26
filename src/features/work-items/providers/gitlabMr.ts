/**
 * GitLab provider：`listPrs`（后端按仓库 Git provider 自动路由到 `glab`）→ `TaskItem[]`。
 *
 * # 为什么不新增 `list_gitlab_mrs` 命令
 *
 * `list_prs_command` 的 dispatch 已经按仓库 remote 解析 provider（GitHub / GitLab / Gitee）。
 * 再开一条 GitLab 专用命令，等于把「哪个仓库用哪个平台」这条判据复制到前端 —— 前端只能
 * 靠项目路径或 remote 去猜，而猜错的一端表现为「GitLab 仓库显示 GitHub 错误」。
 *
 * # 只读
 *
 * 本期 GitLab 能力 = list / view。写操作在 Rust `GitLabPrProvider` 里一律返回
 * `read-only`，所以这里也不提供任何写包装（摆了就是「已支持」的假象）。
 */
import { listPrs } from '@/features/git/api/gitApi';
import { invokeErrorMessage } from '@/shared/utils/invokeError';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { glabMrToTask, type TaskItem } from '../viewModel';

/** 呈现名：徽标 / 开关文案的唯一来源。 */
export const GITLAB_PROVIDER_LABEL = 'GitLab';

/** 与 GitHub 同档：`all` + 50，联调期两边的数量对得上。 */
export const GITLAB_MR_LIST_STATE = 'all';
export const GITLAB_MR_LIST_LIMIT = 50;

/**
 * 拉一次 GitLab MR 列表并映射成 `TaskItem`。
 *
 * `repoLabel` 由宿主注入（`PRListItem` 没有 `owner/name`）；空串 = 不知道。
 */
export async function fetchGitlabMrs(
  workspace: WorkspaceSession,
  repoLabel: string,
): Promise<TaskItem[]> {
  try {
    const rows = await listPrs(workspace, GITLAB_MR_LIST_STATE, GITLAB_MR_LIST_LIMIT);
    return rows.map((mr) => glabMrToTask(mr, repoLabel));
  } catch (err) {
    throw new Error(invokeErrorMessage(err, 'Failed to load GitLab merge requests'));
  }
}
