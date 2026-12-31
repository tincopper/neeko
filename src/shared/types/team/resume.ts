/** 团队恢复（`team_resume`）的账目：四个桶互斥且不遗漏（resumed / skippedAlreadyLive / cold / failed）。 */

/**
 * 一个成员只能「新开」的两个理由（`resume.rs::ColdReason`，wire 上是 `snake_case`）。
 *
 * 两个理由**各自的修法不同**，所以不许合并成一个「不能恢复」：
 *
 * | 值 | 含义 | 用户能做什么 |
 * | --- | --- | --- |
 * | `no_native_session` | 成员行上没有原生会话 id（从未跑出一个回合）| 只能新开一个会话 |
 * | `unsupported_cli` | 有 id，但该 CLI 没有续接语法（qoder / gemini）| 只能新开，或换一个 CLI |
 */
export type ColdReason = 'no_native_session' | 'unsupported_cli';

/** 一个「只能新开」的成员（`resume.rs::ColdMember`）。 */
export interface ColdMember {
  memberId: string;
  /** 为什么回不来（见 [`ColdReason`]）。 */
  reason: ColdReason;
}

/** 一个起不来的成员（`resume.rs::MemberFailure`）—— 逐成员失败**不吞**。 */
export interface MemberFailure {
  memberId: string;
  /** 后端原文（已带 `memberId` 的可读文本），面板不加工。 */
  error: string;
}

/**
 * `team_resume` 的返回（真相源 `resume.rs::TeamResumeReport`）—— 一次恢复的**完整账目**。
 *
 * # 四个桶互斥且不遗漏
 *
 * 每个候选成员恰好落进一个桶：真的起了新进程（[`resumed`]）、本来就有活进程因此跳过
 * （[`skippedAlreadyLive`]，幂等的证据）、只能新开（[`cold`]）、起不来（[`failed`]）。
 *
 * **四个桶都要能被说出来**，尤其 `cold`：静默地少恢复一个成员与「恢复了 0 个」在界面上
 * 长得一模一样，而那正是这次要消灭的缺陷类型（`utils/resumeReport` 把理由变成可见文案）。
 *
 * # `cold` 不是错误
 *
 * 「没有原生 id」是**这个成员的现状**（它还没说过话），不是一次失败：后端刻意**不**给它
 * 起一个裸 CLI（那会让用户以为对话续上了，其实是一个空会话）。
 */
export interface TeamResumeReport {
  /** 被恢复的团队。 */
  teamId: string;
  /** 真的起了新进程的成员（后端按 id 排序）。 */
  resumed: string[];
  /** 本来就有活进程、没动的成员（同一队再点一次恢复就是这种结果）。 */
  skippedAlreadyLive: string[];
  /** 只能新开的成员（理由见 [`ColdReason`]）。 */
  cold: ColdMember[];
  /** 起不来的成员与原因。 */
  failed: MemberFailure[];
}
