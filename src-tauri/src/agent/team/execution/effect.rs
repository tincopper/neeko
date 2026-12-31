//! 领域副作用：一次调用**要执行层做的事**（[`Effect`]）及其唯一编排点 [`apply_effect`]。
//!
//! 执行层不认识线协议（`ToolReply`）：翻译只在 `mcp::dispatch` 发生一次。

use super::close::{close_targets, CloseOutcome, ClosePlan};
use super::ports::{CredentialLedger, MemberExecutor};
use crate::common::error::AppError;

/// 一次调用**要执行层做的事**：领域词汇，不认识任何线协议。
///
/// # 为什么不是 `ToolReply`
///
/// `ToolReply` 是**线协议**词汇：变体名就是 wire 名、结构带 serde 属性、整段会进模型上下文。
/// 执行层只需要三件事 —— 起进程、投递一行文本、关闭一批成员 —— 让它认识 `ToolReply` 有两个
/// 具体代价：
///
/// 1. **本地入口被绑上一条它不用的协议**：面板的 `team_close` 命令与 MCP 工具走同一条执行
///    路径，但它没有 principal、也不背工具信封。复用一行调用就要 `commands/` import 一个
///    MCP 类型，再把回复的六个字段搬进 `ClosedReply`。
/// 2. **翻译点会分裂**：`ToolReply → 副作用` 只该在 MCP 入口发生一次
///    （[`crate::agent::team::mcp::dispatch::effect_for`]）。执行层认识 `ToolReply` 之后，
///    第二个入口就有理由再写一遍同样的 `match`。
///
/// # 为什么没有 `Nothing`
///
/// 「没有副作用」只有一种表示法：`effect_for` 返回 `None`。再加一个 `Effect::Nothing`
/// 就是给同一件事造两个答案（调用方得同时处理 `None` 与 `Nothing`，而两者永远不会同时出现）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Effect {
    /// 起一个**已落库**的成员：签发凭证（并认门）→ 起进程。
    StartMember {
        /// 成员 id（`{name}@{team}`）。
        member_id: String,
    },
    /// 把一段**已经拼好**的投递文本写进成员（`text` 就是接收方看到的那一行）。
    Deliver {
        /// 目标成员 id（队内）。
        to: String,
        /// 完整的投递文本（发送者已拼进正文，见 `delivery::delivery_text`）。
        text: String,
    },
    /// 关闭（见 [`ClosePlan`]）。
    Close(ClosePlan),
}

/// [`apply_effect`] 的结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EffectOutcome {
    /// 起进程 / 投递：执行成功，决定层那条回复本身就是事实。
    Applied,
    /// 关闭：**执行之后**的事实（团队停在哪、谁真的被归档了）。
    Closed(CloseOutcome),
}

/// 兑现一个 [`Effect`]。
///
/// # 为什么在这里而不是在 handler 里
///
/// 「哪种动作、按什么顺序做」是域知识，不是传输知识。写在 handler 里会有两个后果：
/// `mcp/server.rs` 继续变胖（它已经同时管 RPC / 鉴权 / 路由 / 状态），而这段逻辑只能通过发真
/// HTTP 请求才能测。搬到这里之后，handler 只剩「翻译 → 调用 → 回翻」，副作用映射由本文件的
/// 单测直接钉住。
///
/// # 顺序是契约
///
/// `admit` **先于** `spawn`：成员进程一启动就会发第一次工具调用，门若还不认识它的凭证
/// 就是 401。把认门放在起进程之后只能靠「CLI 启动慢」这种概率事件遮掩。
///
/// # 执行层是**必填**的
///
/// 没有「`executor = None` 时假装成功」的分支：静默通过会让队长以为成员已开工 / 消息已送达，
/// 而实际上什么都没有发生。组合根**总是**注入执行者（它没有构造失败的可能），所以这个分支
/// 只会在测试里出现 —— 那里用一个 `NoopExecutor` 比一条会撒谎的生产路径便宜得多。
///
/// # 为什么返回 [`EffectOutcome`]（不是 `()`）
///
/// 两相位让「关闭」有两个版本：决定层能说的是**意图**（「我将关闭这些成员」），调用方要的是
/// 执行之后的**事实**（「团队现在是 `closed`」）。`team_state` 就是最明显的一例：决定层看到
/// 的是 `closing`，而调用返回时团队可能已经是 `closed`。让执行层把结果回写，比让队长自己去
/// 重试一次 `team_status` 才能确认真相便宜得多。
///
/// # 红线 3
///
/// 状态迁移（`finish_member_close` / `finish_team_close`）是 SQLite 写，必须进阻塞池。
/// 本函数因此要 `runtime`：本域**不自己** spawn（同 `TeamManager` 的取舍），但它是
/// 「一次动作 = 进程副作用 + 状态迁移」的唯一编排点，只能在这里成组地等它们。
pub async fn apply_effect(
    runtime: &crate::common::runtime::AppRuntime,
    credentials: &dyn CredentialLedger,
    executor: &dyn MemberExecutor,
    manager: &std::sync::Arc<crate::agent::team::manager::TeamManager>,
    effect: &Effect,
) -> Result<EffectOutcome, AppError> {
    match effect {
        Effect::StartMember { member_id } => {
            // `team_spawn` 永远新开一个对话（模型给的是一份全新的任务）；续接只由
            // `team_resume`（面板）发起 —— 它不是工具，也没有 principal。
            start_member(credentials, executor, member_id, None).await?;
            Ok(EffectOutcome::Applied)
        }
        // `text` 已经由决定层用 `delivery::delivery_text` 拼好：发送者身份是 principal 的
        // 事实（决定层知道），不是执行层的事实（它只该看到「要写进 stdin 的那一行」）。
        Effect::Deliver { to, text } => {
            executor.deliver(to, text).await?;
            Ok(EffectOutcome::Applied)
        }
        Effect::Close(plan) => Ok(EffectOutcome::Closed(
            close_targets(runtime, credentials, executor, manager, plan).await?,
        )),
    }
}

/// 起一个**已落库**的成员：签发凭证（并认门）→ 起进程。
///
/// # 为什么独立于 [`Effect::StartMember`]
///
/// 两个入口都做同一件事：`team_spawn` 的结果（队长经 MCP 工具）与「以队长身份开会话」的
/// 本地命令（人经 Tauri 命令）。`Effect::StartMember` 走的是本函数的封装（一次反序列化 /
/// 一次匹配），而本地入口只需要这个**动作**本身 —— 它没有「工具回复」这个东西。
///
/// 抽成这个动作后，本地入口只依赖两个端口（`CredentialLedger` + `MemberExecutor`），
/// 连 [`Effect`] 都不需要认识。
///
/// # 顺序不可交换
///
/// `admit` **先于** `spawn`：成员进程一启动就会发第一次工具调用，门若还不认识它的凭证就是 401。
pub async fn start_member(
    credentials: &dyn CredentialLedger,
    executor: &dyn MemberExecutor,
    member_id: &str,
    resume_argv: Option<Vec<String>>,
) -> Result<String, AppError> {
    let token = credentials.admit(member_id).await?;
    executor
        .spawn(member_id, &token, resume_argv)
        .await
        .map_err(|err| spawn_failure(member_id, err))
}

/// 起进程失败必须**带着 `member_id`** 回去。
///
/// 成员已经落库（决策层成功），丢掉 id 的后果是：队长看到一条裸错误，既不知道是哪个成员
/// 没起来，也无法 `team_status` / `team_close` 收拾它 —— 而「可查询、可清理」正是两相位
/// 设计的全部理由。
fn spawn_failure(member_id: &str, err: AppError) -> AppError {
    AppError::Terminal(format!(
        "member `{member_id}` was created but could not be started: {err}; it is still in the \
         roster, so `team_status` lists it and `team_close` can retire it"
    ))
}
