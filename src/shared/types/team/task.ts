/**
 * 任务板相关：列行（`TaskCard`，无正文）· 详情（`TaskDetail`，点开才拉）·
 * 重试回包（`TeamTask`）· 产物引用。
 */

import type { TeamTaskState, Workspace } from './enums';
import type { MemberEventView } from './events';

/** 产物引用的类别（只存定位信息，不存内容）。 */
export type ArtifactKind = 'path' | 'commit' | 'pull_request';

/** 产物引用（路径 / commit / PR）。 */
export interface Artifact {
  kind: ArtifactKind;
  value: string;
}

/**
 * 任务板上的一行 —— **没有 `body`**（红线 4：派活正文长度无上限，列载荷里不可能出现）。
 *
 * `summary` 是另一件事：后端落库时已硬截到 4 KiB，并置 `summaryTruncated`。
 */
export interface TaskCard {
  /**
   * 任务 id —— **只在 [`teamId`] 之内唯一**（每个队的板都从 `t1` 开始编号）。
   *
   * 两列必须一起用：详情请求是 `team_task_detail(teamId, taskId)`，只传 id 无法表达
   * 「点的是哪个队的 t1」。
   */
  id: string;
  /**
   * 所属团队（后端 `view.rs::TaskCard::team_id`）。
   *
   * 存在的唯一理由是**让面板不必猜父级**：卡片是详情请求的两个参数的唯一来源，
   * 缺了它调用点要么去取当前团队的 id（换队/多队并列时就错），要么从别处拼（红线 12）。
   */
  teamId: string;
  title: string;
  state: TeamTaskState;
  /** 持有者 member id。 */
  owner: string | null;
  /**
   * 被指派的成员 id（**计划事实**：谁该做；`owner` 是执行事实：谁在做）。
   *
   * `null` = 未指派（包括后端 v24 之前建的老行，以及老后端根本不发这个字段的
   * `undefined` —— 消费侧用 `?? owner` 兼容两种）。指派**不改**状态：`state` 仍是
   * `pending`、`owner` 仍为空。
   */
  assignee: string | null;
  workspace: Workspace;
  dependsOn: string[];
  claimedAt: number | null;
  leaseTtl: number;
  summary: string | null;
  summaryTruncated: boolean;
  artifacts: Artifact[];
  /** 被回收次数（> 0 意味着「反复失败」）。 */
  reclaimCount: number;
}

/**
 * 任务详情（`team_task_detail`，**点开才拉**）：列视图 + 派活正文（线上是平铺的）。
 *
 * 字段名以 `view.rs::TaskDetail` 的 serde 输出为唯一真相（`rename_all = "camelCase"`）：
 * 步骤轨迹叫 `events` / `eventsTruncated` —— 与 [`MemberDetail`] 同名字段是**同一个类型**
 * （`MemberEventView`），两个载荷不该给同一样东西取两个名字。曾经这里叫 `steps`，
 * 与后端不一致，于是用户点开任务时 `detail.steps.length` 直接抛 TypeError。
 */
export interface TaskDetail extends TaskCard {
  /** 派活正文（长度无上限 —— 这就是它不在列路径里的原因）。 */
  body: string;
  /**
   * 这个任务的**步骤轨迹**（subject = 任务 id 的审计行，最新在前）。
   *
   * 「开工文档」(`body`) 与「完成回报」(`summary`) 并存、互不覆盖；中间发生了什么
   * 看 events。上界 50（`MAX_TASK_EVENTS`），`eventsTruncated` = 还有更早的。
   */
  events: MemberEventView[];
  /** 还有更早的步骤没取回。 */
  eventsTruncated: boolean;
}

/**
 * 一个任务步骤轨迹的**一页**（`team_task_events`，向前翻页）。
 *
 * 与 [`TaskDetail`] 的分工：详情是「点开拉一屏」（含派活正文），轨迹是「一路往回翻」。
 * 合成一条命令会让每次翻页都重传正文。
 */
export interface TaskEventsPage {
  /** 本页事件（最新在前）。 */
  events: MemberEventView[];
  /** 还有更早的一页（`events` 已按后端上界收敛）。 */
  hasMore: boolean;
}

/**
 * 任务行本体 —— `team_task_retry` 的返回值（与 Rust `types::TeamTask` 的 serde 输出
 * 逐字一致，`rename_all = "camelCase"`）。
 *
 * 与 [`TaskDetail`] 的差别是**没有步骤轨迹**：重试只改状态与执行事实，面板刷新靠
 * 快照脉冲（`refresh`），不靠这个回包携带历史 —— 所以这里不发明第二个事件载荷。
 */
export interface TeamTask extends TaskCard {
  /** 派活正文（回包里带着；面板不渲染它 —— 详情仍走 `team_task_detail`，红线 4）。 */
  body: string;
}
