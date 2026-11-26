/**
 * Linear provider：账户级只读工作项 → `TaskItem[]`。
 *
 * # 为什么没有 `workspace` 参数
 *
 * Linear 的 issue 挂在 team/project 上，不挂在某个 Git 仓库上。这与 GitHub/GitLab 的
 * PR/MR 是**结构性差异**，不是实现偷懒：给它塞一个 `workspace` 会让「换 worktree 就换
 * issue 列表」这种不成立的行为看起来成立。
 *
 * # 未配置时不请求
 *
 * 后端命令在 keychain 无密钥时返回错误（不发匿名请求）；这里把它翻译成一句可读原因，
 * 让 Tasks 的 provider 错误横幅能说清「是没连上，不是加载失败」。
 */
import { linearListWorkItems, type LinearIssueDto } from '@/shared/api/integrationsApi';
import { invokeErrorMessage } from '@/shared/utils/invokeError';

import { linearIssueToTask, type TaskItem } from '../viewModel';

/** 呈现名：徽标 / 文案的唯一来源。 */
export const LINEAR_PROVIDER_LABEL = 'Linear';

/**
 * 单次拉取上限。与后端 `LINEAR_PAGE_LIMIT`（50）同值：后端会 `clamp`，这里对齐是为了
 * 「前端要求的数量」与「后端愿意给的数量」不出现两套说法。
 */
export const LINEAR_LIST_LIMIT = 50;

/** 拉一次 Linear 工作项并映射成 `TaskItem`。 */
export async function fetchLinearIssues(limit = LINEAR_LIST_LIMIT): Promise<TaskItem[]> {
  try {
    const rows: LinearIssueDto[] = await linearListWorkItems(limit);
    return rows.map(linearIssueToTask);
  } catch (err) {
    throw new Error(invokeErrorMessage(err, 'Failed to load Linear issues'));
  }
}
