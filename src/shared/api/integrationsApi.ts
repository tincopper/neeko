/**
 * 外部 Provider 的 IPC 薄封装（Linear keychain 连接 + 只读工作项）。
 *
 * # 为什么在 `shared/api/` 而不是 `features/work-items/api/`
 *
 * Linear 的连接状态是**机器/账户级**事实，与「哪个项目 / 哪个 Workspace」无关。它的两个
 * 消费者分属不同域：`features/settings`（Integrations 页）与 `features/work-items`
 * （Tasks 看板）。挂在任一侧都会让另一侧反向依赖那个域的内部文件 —— 本仓的依赖方向只有
 * features → shared（同 `shared/api/fileBytes.ts` 的理由）。
 *
 * # 纪律
 *
 * 与其它 api 文件相同：只做 invoke，不做校验/默认值/错误改写。
 * **没有任何函数返回密钥** —— 后端命令的返回形状里就没有那个字段。
 */
import { invoke } from '@tauri-apps/api/core';

import type { IntegrationState } from '@/shared/types';

/** Linear 只读工作项（与 Rust `LinearIssue` 同形）。 */
export interface LinearIssueDto {
  id: string;
  identifier: string;
  title: string;
  state: string;
  assignee: string | null;
  labels: string[];
  createdAt: string;
  updatedAt: string;
  url: string;
}

/** 当前 Linear 连接状态（非敏感）。 */
export function linearStatus(): Promise<IntegrationState> {
  return invoke<IntegrationState>('linear_status');
}

/**
 * 验证并保存 Linear Personal API Key。
 *
 * `apiKey` 只在这一次调用里出现；返回的是状态，不是回显。
 */
export function linearConnect(apiKey: string): Promise<IntegrationState> {
  return invoke<IntegrationState>('linear_connect', { apiKey });
}

/** 删除已保存的 Linear API Key（幂等）。 */
export function linearDisconnect(): Promise<IntegrationState> {
  return invoke<IntegrationState>('linear_disconnect');
}

/** 只读 Linear 工作项（账户级，不绑定项目）。 */
export function linearListWorkItems(limit?: number): Promise<LinearIssueDto[]> {
  return invoke<LinearIssueDto[]>('linear_list_work_items', { limit });
}
