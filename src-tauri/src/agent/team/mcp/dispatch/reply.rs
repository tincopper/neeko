//! 线协议 ⇄ 领域副作用 —— **唯一**翻译点。
//!
//! [`ToolReply`] 是线协议词汇（变体名 = wire 名、整段进模型上下文），`Effect` 是领域动作。
//! 翻译集中在这里：新增 `ToolReply` 变体 → [`effect_for`] 的穷尽 `match` 编译不过，
//! 副作用不会静默丢失。

use crate::agent::team::execution;

use super::core::ToolReply;

// ═══════════════════════════════════════════════════════════════════
// 线协议 ⇄ 领域副作用（**唯一**翻译点）
// ═══════════════════════════════════════════════════════════════════

/// 这条回复有没有**副作用**要做？做哪一件？
///
/// # 为什么翻译只在这里
///
/// `ToolReply` 是线协议（变体名 = wire 名、整段进模型上下文），`Effect` 是领域动作。
/// 两者之间的翻译若散在调用点，第二个入口（本地面板命令）就会写一份长得像、判据不同的
/// `match`；更糟的是**新增一个工具时谁都可能忘了加翻译**，而症状是「工具返回成功、副作用
/// 静默不发生」。
///
/// # 「没有副作用」只有一种表示法：`None`
///
/// 不引入 `Effect::Nothing`：两个表示法意味着调用方要同时处理 `None` 与 `Nothing`，而它们
/// 永远不会同时出现。
///
/// # 一一对应由**编译器**兜住
///
/// 下面的 `match` 是穷尽的（没有 `_ => None`）：新增 `ToolReply` 变体 → 编译不过，直到你
/// 明确回答「它要不要副作用」。判据：`every_tool_reply_variant_is_translated`。
#[must_use]
pub fn effect_for(reply: &ToolReply) -> Option<execution::Effect> {
    match reply {
        ToolReply::MemberCreated { member_id, .. } => Some(execution::Effect::StartMember {
            member_id: member_id.clone(),
        }),
        ToolReply::NeedsDelivery { to, text } => Some(execution::Effect::Deliver {
            to: to.clone(),
            text: text.clone(),
        }),
        ToolReply::Closed {
            team_id,
            member_id,
            members_closed,
            team_state,
            notes,
            ..
        } => Some(execution::Effect::Close(execution::ClosePlan {
            team_id: team_id.clone(),
            member_id: member_id.clone(),
            targets: members_closed.clone(),
            team_state: *team_state,
            notes: notes.clone(),
        })),
        // 纯数据（板视图 / 任务行 / 等待结局 / 只读配置面）：没有进程副作用。
        ToolReply::Status(_)
        | ToolReply::Tasks(_)
        | ToolReply::Options(_)
        | ToolReply::Task(_)
        | ToolReply::TeamList(_)
        | ToolReply::Wait(_) => None,
    }
}

/// 执行结果 → 要交给调用方的回复（**只**在 MCP 入口调用）。
///
/// `Applied` ⇒ 决定层那条回复本身就是事实（起进程 / 投递成功没有第二个版本）。
/// `Closed` ⇒ 用执行之后的**事实**构造一条新 `Closed`（团队可能已经从 `closing` 变成
/// `closed`，`members_closed` 也从待关列表变成了真关掉的名单）。
#[must_use]
pub fn reply_for(reply: &ToolReply, outcome: execution::EffectOutcome) -> ToolReply {
    match outcome {
        execution::EffectOutcome::Applied => reply.clone(),
        execution::EffectOutcome::Closed(closed) => ToolReply::Closed {
            team_id: closed.team_id,
            member_id: closed.member_id,
            members_closed: closed.members_closed,
            members_failed: closed.members_failed,
            team_state: closed.team_state,
            notes: closed.notes,
        },
    }
}
