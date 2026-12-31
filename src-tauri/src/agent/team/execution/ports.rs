//! 执行层端口：成员进程副作用（[`MemberExecutor`]）与凭证签发（[`CredentialLedger`]）。
//!
//! 端点只交出结论，不认识 PTY / 项目库 / 门；两个 trait 由组合根实现，本域可只用
//! `TeamManager` + 两张假表被单测驱动。

use crate::common::error::AppError;

/// 执行层：**唯一**能制造进程副作用的接口。
///
/// # 为什么是端口
///
/// 端点跑在 HTTP handler 里，只看得见「工具说了什么」。真正起进程 / 写字节需要
/// `AppHandle` + `TerminalRouter` + 项目库 —— 三样都只有组合根有。把执行者作为端口注入，
/// 本域就仍然可以只用 `TeamManager` + 两张假表被单测驱动。
///
/// # 为什么两个方法在同一个 trait
///
/// 它们是**同一个角色**（成员进程的持有者）的两个动作：起进程、往它嘴里写话。拆成两个
/// trait 只会让组合根实现两个空壳（同一个 `AppHandle` 被存两次），而调用方要在两个
/// `Option` 之间做同一个判断（「执行层接了吗」）。
///
/// # 为什么是 `async`
///
/// 起 PTY 走 `TerminalRouter::create_session`（async），投递要进阻塞池。在同步签名里做这两件
/// 事就只剩 `block_on` 一条路 —— 那会在 handler 线程上阻塞 tokio worker（红线 3）。
#[async_trait::async_trait]
pub trait MemberExecutor: Send + Sync {
    /// 为一个**已落库**的成员起进程，返回它的 PTY 会话 id。
    ///
    /// 返回 id 而不是回填成员行：句柄是**进程期资源**，成员行跨重启（v22 起不再有
    /// `terminal_id` 列）。归属与活性由登记时写入的 `SessionAttribution` 回答。
    /// 调用方拿到 id 只为「起完立刻打开 tab」这一类当次动作。
    ///
    /// `token` 是该成员的凭证**明文**（由 [`CredentialLedger::admit`] 签发并已让门认识）。
    /// 它只在本函数内出现一次，随即进启动参数的 MCP 配置（design §3.1「明文只下发一次」）。
    ///
    /// `resume_argv` 是**续接片段**（`None` = 新开一个空白对话）。它**不是身份**：成员的
    /// 身份是成员行上的 `agent_session_id`；片段只是「接着哪个对话」这条指令，由
    /// [`crate::conversation::adapters::resume_argv_for`] 给出、由
    /// [`plan_member_spawn`] 放到启动行的开头。
    ///
    /// 失败语义是「成员已落库但没有进程」——两相位设计里这是**可查询、可清理**的状态
    /// （见 `mcp::dispatch::ToolReply::MemberCreated` 的文档），所以错误原样上抛，不在这里
    /// 回滚成员。
    async fn spawn(
        &self,
        member_id: &str,
        token: &str,
        resume_argv: Option<Vec<String>>,
    ) -> Result<String, AppError>;

    /// 把一条队内消息投递给成员。
    ///
    /// 通道选择（`Pty` 写 stdin / `Mcp` 无法推送）是执行层的策略：端点不知道成员行里
    /// 那个 `channel` 字段，也不应该知道。
    async fn deliver(&self, member_id: &str, message: &str) -> Result<(), AppError>;

    /// **请求**关掉成员的进程（两相位里的「动手」那一半，design §7.1）。
    ///
    /// # 语义是**只关进程**，而且只是「请求」
    ///
    /// 状态迁移由调用方在关闭成功之后做（`TeamManager::finish_member_close`），因为
    /// 「先 close PTY，再归档成员」是 design §7.1 写死的顺序 —— 反过来会出现
    /// 「成员行已 `Offline`、PTY 还活着」的窗口：域侧认为它已消失，而那个会话还在收发，
    /// 谁也不会去收。
    ///
    /// **返回 `Ok` 只保证 kill 已发出**，不保证进程已经消失：PTY 的收尾在另一个线程里完成
    /// （`close_session` 是 remove-then-close 的 async 形态）。所以「归档成员 + 撤凭证」可能
    /// 先于「进程消失」发生 —— 这**不影响**正确性（凭证撤掉之后它再也调不动工具），但任何
    /// 面向用户的说明都不得写成「进程已关」（见 [`close_notes`] 的那条 note）。
    ///
    /// 不引入「等待进程消失」的形态是**有意的**：一个可能卡 30 秒的关闭会把面板与队长的
    /// 每一次 `team_close` 都变成一个可能超时的操作，而它换来的保证并不是安全性质的（安全
    /// 性由撤凭证给出）。
    ///
    /// # 幂等是契约（不是为了方便）
    ///
    /// 三种「本来就没有进程」的情形都算**成功**：
    ///
    /// | 情形 | 为什么算成功 |
    /// | --- | --- |
    /// | 从未起来过（活性注册表里没有它的会话） | 本来就没进程，目标状态已达成 |
    /// | 该会话已被关掉（terminal 域不认识它） | 目标状态已达成；把「已经不在」报成错误会让队长卡在一个终态上 |
    /// | 重复调用（整队关闭重试） | 整队关闭必须可重试，否则一个坏成员能把整个队钉在 `closing` |
    ///
    /// 反例（本契约挡的正是它）：把「会话不存在」返回成 `Err` ⇒ 队长每次重试都在同一个
    /// 成员上得到同一条错误，而它已经没有任何可做的事了。
    async fn close(&self, member_id: &str) -> Result<(), AppError>;
}

/// 凭证面：为成员签发**一次**明文凭证，并让端点的门**立即**接受它。
///
/// # 为什么「签发 + 认门」是一个动作
///
/// 两件事分开做就会出现一个窗口：库里已有新凭证、门却还不认识它 —— 成员的**首次**调用
/// 因此 401（而它就在窗口里刚启动）。归并成一个动作，窗口就不存在，调用方也不可能
/// 只做一半。
///
/// # 为什么由端点实现
///
/// 门与「谁能进来」是同一件事（同一个 `TeamServerState`）。让本域去实现会把门拖进来，
/// 而本文件现在的依赖是「回复形态 + per-CLI 数据」—— 保持这个依赖集，执行层才能在没有
/// HTTP、没有 `AppHandle` 的情况下被测试。
#[async_trait::async_trait]
pub trait CredentialLedger: Send + Sync {
    /// 返回该成员的凭证**明文**（落库只存 hash）。
    async fn admit(&self, member_id: &str) -> Result<String, AppError>;

    /// 重新组装身份表与门的期望集合（不签发任何新凭证）。
    ///
    /// # 为什么这是一个独立动作，而不是「再 admit 一次」
    ///
    /// `admit` 会**轮换**凭证（旧明文立即失效）—— 用它来刷新等于在关闭成员时又把一把新
    /// 钥匙造出来。而关闭要的恰好是反面：把库里的 `token_hash` 清空之后，让门**忘掉**它。
    ///
    /// 实现只有一个（`TeamServerState::refresh_credentials`，从库重新组装 + 先表后门），
    /// 本方法只是它在端口上的名字：执行层不该认识 `TeamServerState`、HTTP 或门。
    async fn refresh(&self) -> Result<(), AppError>;
}
