/** 审计事件行（`MemberEventView`）—— 任务详情与成员详情共用的同一个类型。 */

/**
 * 一条审计记录的**成员详情视图**（真相源 `view.rs::MemberEventView`）。
 *
 * `kind` 是**开集字符串**（后端：新增事件类别不该要求一次迁移，也不要求一次 TS 改动）：
 * 未知类别必须原样显示，不得当成空字符串或丢行。
 */
export interface MemberEventView {
  /**
   * 审计行 id（`team_event.id`，稳定且单调递增）。
   *
   * 用途只有两个：列表 key 与翻页游标。它**不是**任务身份也不是 run 身份 ——
   * 审计行身份只用来定位「这一行」（红线 12：身份不从别的 id 借）。
   *
   * 没有它就只能按下标认行：翻页时新事件插在最前面会让所有下标平移，去重也无从谈起。
   */
  id: number;
  /** 发生时间（epoch 毫秒）。 */
  at: number;
  /** 事件类别（`claim` / `update` / `signal` / `close_member` …）。 */
  kind: string;
  /** 触发者：成员 id 或 `system` / 队长 id。 */
  actor: string;
  /** 被操作对象（任务 id / 成员 id）。 */
  subject: string | null;
  /** 附加上下文（后端写的短文本）。 */
  detail: string | null;
}
