//! MCP 工具调用 → `TeamManager`（design §4.2 的**唯一**调度点）。
//!
//! # 这一层做什么，不做什么
//!
//! 做三件事，顺序固定（顺序本身就是契约）：
//!
//! 1. **翻译** `wire` 名 → `schema::ToolName`；未知 → `NotFound` 且错误信息列出已知工具名
//!    （模型据此自我纠正，而不是收到一句 "unknown tool"）。
//! 2. **授权** [`crate::agent::team::authorize::authorize`]（只看角色）。
//! 3. **入参校验**（存在性 / 归属 / 状态闭集）后**委派**给 `TeamManager` 的既有方法。
//!
//! 不做：状态机裁决（`manager`/`completion`）、租约计算（`lease`）。投递与起进程都是
//! **执行层**的事（`team_send` 只返回 [`ToolReply::NeedsDelivery`]、`team_spawn` 只返回
//! [`ToolReply::MemberCreated`]），消费侧是 [`crate::agent::team::execution::apply_effect`]
//! —— 那是决策 → 执行的**唯一**交接点：本目录不写任何字节、不起任何进程。
//!
//! # 线协议词汇只在本目录与 handler 之间出现（[`effect_for`] / [`reply_for`]）
//!
//! [`ToolReply`] 是**线协议**词汇（变体名就是 wire 名、整段会进模型上下文）。执行层因此不认识
//! 它，只认识领域副作用 [`crate::agent::team::execution::Effect`]：
//!
//! ```text
//! ToolReply ──effect_for──▶ Option<Effect> ──apply_effect──▶ EffectOutcome ──reply_for──▶ ToolReply
//! ```
//!
//! 两个箭头各只有一份实现：本目录负责「回复 → 副作用」与「结果 → 回复」，执行层负责「副作用
//! → 动手」。于是新增一个工具时漏加翻译会以**编译错误**出现（`effect_for` 的 `match` 没有
//! `_` 分支），而不是让那个工具的副作用静默地不发生。
//! 回复只携带「队长能行动的信息」—— 执行参数从成员行推导，不随回复走（见该变体的文档）。
//!
//! # 入口：生产只有 [`call_async`]
//!
//! `team_wait` 必须在**工具调用内**阻塞（design §4.3：队长物理上无法边等边干活），
//! 而阻塞需要 `.await`；同时写库工具必须进阻塞池（红线 3）。两条都由 [`call_async`]
//! 兑现，所以它是唯一的生产入口。同步的 `dispatch::call` 是 `#[cfg(test)]` —— 留一个能在
//! async 上下文直接调的同步入口，等于给「把 SQLite 写回 tokio worker」留后门。
//!
//! 两者共用同一份翻译 / 授权 / 同步分支：复制第二份授权矩阵会让「worker 能不能调 X」
//! 出现两个会漂移的答案。
//!
//! # 载荷契约（红线 4）
//!
//! [`ToolReply`] 里**任何字段都不得承载 transcript**。`Status` 视图只有 id / 名字 /
//! 状态 / 租约剩余秒 + 三个计数（恒定小载荷）；成员全文走 `conversation` 分页
//! （design §7.3）。`Tasks` 变体返回的是板上的任务行——它们的 `summary` 已由
//! `store::clamp_summary` 截到 4 KiB，且**不含**任何工具输出片段。
//! `Wait` 变体更窄：成员行只有 `id/name/role/state/verification`，任务行只有
//! `id/state/owner/reclaim_count/租约剩余秒`（连 `summary` 都不带 —— 等待是长轮次调用，
//! 回来的必须是「还在跑吗」而不是一份可用它替代 `team_status` 的板视图）。
//!
//! # 错误信息的可读性要求
//!
//! 错误是写给**队长模型**看的提示，不是给日志看的状态码。所以每条错误都必须说清
//! 「哪个工具、哪个入参、允许什么」。这也是为什么本层不用 `AppError::Unknown`。
//!
//! # 模块划分（按各自拥有的数据，不按行数）
//!
//! - [`core`]：线协议类型（[`ToolReply`]）+ 唯一入口 [`call_async`] + 逐工具路由
//!   + 「关闭中的写门禁」；
//! - [`tools`] / [`tasks`] / [`wait`]：逐工具实现（团队生命周期 / 任务板 / 等待）；
//! - [`validate`]：纯 JSON 入参解析（不读 `TeamManager`）；
//! - [`resolve`]：需要读状态的入参解析（团队 / 成员 / 任务行 / spawn 缺省值）；
//! - [`reply`]：线协议 ⇄ 领域副作用的**唯一**翻译点。

mod core;
mod reply;
mod resolve;
mod tasks;
mod tools;
mod validate;
mod wait;

pub use core::{call_async, ToolReply, DEFAULT_LEASE_TTL_SECS, WAIT_TIMEOUT_MAX_SECS};
pub use reply::{effect_for, reply_for};

pub(crate) use resolve::assignee_value;
pub(crate) use validate::reject_control_chars;

#[cfg(test)]
mod tests;
