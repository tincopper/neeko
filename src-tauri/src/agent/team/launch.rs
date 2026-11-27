//! 以队长身份开会话的**业务编排**（建队 → 起队长 → 可选投递初始上下文）。
//!
//! # 为什么它不在 `commands.rs`
//!
//! 同一条编排有两个入口，且它们的返回形态**不同**：
//!
//! | 入口 | 调用方 | 返回 |
//! | --- | --- | --- |
//! | `commands::start_team_session` | Team 面板（用户点「新建团队」） | 纯 `TeamSession` |
//! | `app::work_item_dispatch` | Tasks 面板（把工作项派给新团队） | 团队 + 首次上下文投递结果 |
//!
//! 第二个入口需要「团队已建好、队长已起、但上下文没投进去」这一档**部分成功**，而
//! `TeamSession` 表达不了它。把编排抽到本文件之后，两个入口共用同一份校验与启动顺序，
//! 只在「怎么呈现结果」上分叉 —— 命令层继续保持极薄（红线 6）。
//!
//! # 顺序即契约（与原先的命令体逐条一致）
//!
//! ```text
//! 端点门面        → 没有它，队长起来了也连不上工具面 ⇒ 先拒（此时库里什么也没有）
//! 项目环境         → 未知 project_id 直接拒
//! 工作区地址       → `(project_id, workspace_worktree)` → 已校验的 WorkspaceRef
//! 规范化项目路径   → 信任根（红线 8），I/O ⇒ 阻塞池
//! plan_team        → 纯函数：准入 + 空 project_id + 两行装配（拒绝都发生在写库之前）
//! create_team_with_lead → 一次写入，不留「没有队长的团队」
//! start_member     → 与成员完全同一条执行路径（签发凭证 → 起 PTY → 回填句柄）
//! 初始上下文       → 可选：经 `MemberExecutor::deliver` 写进队长 stdin
//! ```
//!
//! # 初始上下文为什么走投递端口，而不是塞进 preamble
//!
//! 角色 preamble 的预算是固定的（`identity::MAX_PREAMBLE_CHARS`），而工作项正文长度由
//! 用户决定。更重要的是两者语义不同：preamble 回答「你是谁」，工作项回答「这次要做什么」。
//! 把后者塞进前者会让一条长工作项把协作协议挤出预算（静默丢失工具面规则）。
//!
//! 投递复用 {@link crate::agent::team::execution::MemberExecutor::deliver}：它已经处理了
//! per-CLI 的提交形态（`PtySubmit`）、两笔写入协议与「没有活会话」的拒绝理由。命令层
//! 直接拿 PTY writer 会绕过这三样。

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::agent::team::bootstrap::{self, new_team_id, plan_team};
use crate::agent::team::execution;
use crate::agent::team::manager::now_millis;
use crate::agent::team::types::TeamConfig;
use crate::common::error::AppError;
use crate::AppStateWrapper;

/// 初始上下文投递前的**静置时间**。
///
/// 队长是一个刚起来的 TUI：它的输入框还没画出来时写进去的字节会被丢弃。`team_send`
/// 没有这个问题（它的触发是人的一次点击，那时成员早已在等输入）；而这里是「刚 spawn
/// 完就写」，所以需要一个短的静置窗口。
///
/// 400ms 是**经验值，不是保证**：慢机器上仍可能丢。丢了的后果是「团队起来了、工作项没
/// 派进去」，返回里带 `deliveryWarning`，用户可以在团队面板里补一句话。不做无限重试：
/// 一个能卡住 30 秒的建队动作比一次可解释的失败更糟。
const INITIAL_PROMPT_SETTLE: Duration = Duration::from_millis(400);

/// 初始上下文的字节上限。
///
/// **不复用 `delivery::MESSAGE_MAX_BYTES`（2 KiB）**：那是模型之间的插话预算，而这里是
/// 一次性的「这次要做什么」，正常工作项的正文比它长得多。也不做截断：截掉半条需求比
/// 拒绝它危险得多（队长会照着一个残缺的描述拆活）。
pub const INITIAL_PROMPT_MAX_BYTES: usize = 16 * 1024;

/// 建队请求（两个入口共用）。
pub struct StartTeamInput {
    /// 拥有这个团队**执行环境**的项目 id（未知 id 在写库前拒绝）。
    pub project_id: String,
    /// 队长用哪个 CLI。
    pub agent_id: String,
    /// 团队根（会被规范化成信任根）。
    pub project_path: String,
    /// 团队所在工作树的身份分量（`None` = 主 checkout）。
    pub workspace_worktree: Option<String>,
    /// 团队显示名；`None` = 由后端取工作区目录名。
    pub name: Option<String>,
    /// 团队组成配置；`None` = 全默认。
    pub config: Option<TeamConfig>,
    /// 队长起来后要收到的第一段用户上下文（工作项指令）。`None` / 空白 = 不投递。
    pub initial_prompt: Option<String>,
}

/// 建队结果：**团队与队长能行动的三样** + 初始上下文的投递结果。
///
/// `session` 的字段与 `commands::TeamSession` 同源（后者由它装配），但这里额外带
/// `team_name`（执行记录的 label 与团队 tab 标题都要它）与 `delivery_warning`。
pub struct TeamStart {
    /// 新团队 id。
    pub team_id: String,
    /// 团队显示名（用户填的或后端派生的）。
    pub team_name: String,
    /// 队长成员 id（`lead@{team}`）。
    pub member_id: String,
    /// 队长 PTY 的会话 id。
    pub terminal_id: String,
    /// 队员 MCP 配置里要连的端点。
    pub endpoint_url: String,
    /// 队长的 agent（前端 tab 栏的品牌图标用）。
    pub lead_agent_id: String,
    /// 初始上下文投递失败时的**可读原因**（`None` = 没投或投成功）。
    ///
    /// 它是一条**部分成功**的记录：团队在跑、队长在跑，只是那句「这次要做什么」没送到。
    /// 所以它不升级成 `Err`（那会丢掉一个真实存在、可查询、可清理的团队），也不静默
    /// 吞掉（用户会以为活已经派出去了）。
    pub delivery_warning: Option<String>,
}

/// 以队长身份开一个会话（建队 + 起队长 + 可选投递初始上下文）。
///
/// **调用契约**：`start_team_session` 命令与 `app::work_item_dispatch` 都走这里；
/// 不要在别处重写其中任何一步（校验顺序、准入判据、凭证顺序都只有这一份）。
pub async fn start_team(
    state: &AppStateWrapper,
    input: StartTeamInput,
) -> Result<TeamStart, AppError> {
    // 初始上下文在**任何写入之前**校验：一条注定超限的提示不该先建出一个团队。
    let initial_prompt = match input.initial_prompt.as_deref() {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                ensure_initial_prompt_fits(trimmed)?;
                Some(trimmed.to_owned())
            }
        }
        None => None,
    };

    // 端点门面 = 成员 MCP 配置里的 URL + 签发凭证的端口 + 起进程的执行者。
    // 三样同源（一次取出，不可能只拿半个）；没有端点就没有工具面，也就没有队长 ——
    // 在**任何写入之前**拒绝，不留死团队。
    let surface = state.team_surface().ok_or_else(no_endpoint)?;

    // 项目的存在性同样是「能不能做这件事」的前置条件，所以与端点同一台阶：
    // 未知 id ⇒ 可读的 `NotFound`，且**早于**路径规范化与建队写入。
    state.project_environment(&input.project_id)?;

    // 工作区地址：`(project_id, workspace_worktree)` → 已校验的 [`WorkspaceRef`]。
    // 它同时回答两件事：这个工作树确实属于这个项目；团队根该是哪个（`repo.root()`）。
    let workspace = crate::common::git::WorkspaceSession::of(
        input.project_id.clone(),
        input.workspace_worktree.clone(),
    );
    let (_target, repo) = state.resolve_workspace_target(&workspace).await?;

    // 信任根（红线 8）+ 配置校验：两者都是 I/O 或依赖规范化后的根 ⇒ 同一个阻塞池任务
    // （红线 3）。顺序即契约：先有根，再判「默认 worktree 是否落在根内」。
    let config = input.config.unwrap_or_default();
    let config_for_check = config.clone();
    let project_path = input.project_path.clone();
    let root = state
        .runtime
        .spawn_blocking(move || -> Result<PathBuf, AppError> {
            let root = canonical_project_root(&project_path)?;
            bootstrap::validate_config(&config_for_check, &root)?;
            Ok(root)
        })
        .await
        .map_err(|err| AppError::Unknown(format!("resolving the project path failed: {err}")))??;

    // 团队根必须**就是**调用方点名的工作区：两个事实（跑在哪 / 记成哪个单元）指向不同的
    // 目录时，历史归属与侧栏分组会各说一套，而两套界面都在「说实话」。
    if root != Path::new(repo.root()) {
        return Err(AppError::InvalidInput(format!(
            "the team root must be the workspace you named: `project_path` resolves to {} but the \
             workspace `{}` is {}",
            root.display(),
            repo.key(),
            repo.root()
        )));
    }

    // 纯计划：准入拒绝（包括「起得来但连不上工具面」）全部发生在写库之前。
    let now = now_millis();
    let plan = plan_team(
        &input.agent_id,
        &input.project_id,
        &root,
        repo.worktree_path().map(PathBuf::from),
        input.name.as_deref(),
        &new_team_id(now),
        now,
        &config,
    )?;

    // 团队 + 队长一次写入。
    let (team, lead) = (plan.team.clone(), plan.lead.clone());
    let manager = std::sync::Arc::clone(&state.team_manager);
    state
        .runtime
        .spawn_blocking(move || manager.create_team_with_lead(team, lead))
        .await
        .map_err(|err| AppError::Unknown(format!("creating the team failed: {err}")))??;

    // 与成员**完全同一条**执行路径：签发凭证（并认门）→ 起 PTY → 回填句柄。
    let terminal_id = execution::start_member(
        surface.credentials.as_ref(),
        surface.executor.as_ref(),
        &plan.lead.id,
        None,
    )
    .await?;

    log::info!(
        "[agent-team] team {} started with lead {} ({})",
        plan.team.id,
        plan.lead.id,
        plan.lead.agent_id
    );

    let delivery_warning = match initial_prompt {
        None => None,
        Some(prompt) => {
            tokio::time::sleep(INITIAL_PROMPT_SETTLE).await;
            match surface.executor.deliver(&plan.lead.id, &prompt).await {
                Ok(()) => None,
                Err(err) => Some(format!(
                    "team `{}` is open and its lead is running, but the work item context could \
                     not be delivered to it: {err}",
                    plan.team.id
                )),
            }
        }
    };

    Ok(TeamStart {
        team_id: plan.team.id,
        team_name: plan.team.name,
        member_id: plan.lead.id,
        terminal_id,
        endpoint_url: surface.endpoint_url,
        lead_agent_id: plan.lead.agent_id,
        delivery_warning,
    })
}

/// 初始上下文的长度闸门：超限**拒绝**，不截断。
pub fn ensure_initial_prompt_fits(prompt: &str) -> Result<(), AppError> {
    if prompt.len() <= INITIAL_PROMPT_MAX_BYTES {
        return Ok(());
    }
    Err(AppError::InvalidInput(format!(
        "the work item context is {} bytes, over the {}-byte limit for a team's first message. \
         Shorten the work item body (the lead can read files from the workspace itself), then \
         dispatch again",
        prompt.len(),
        INITIAL_PROMPT_MAX_BYTES
    )))
}

/// 一条统一的拒绝：「团队端点没起来」。
///
/// 三个写入口（建队 / 恢复 / 关闭）拿到**同一句**话：它们缺的是同一个东西（凭证面与执行者
/// 都由端点提供），给几种措辞只会让排查者以为是几个故障。所以文案刻意不绑定某一个动作。
pub(crate) fn no_endpoint() -> AppError {
    AppError::Unsupported(
        "the team mcp endpoint is not running, so a lead or member could not reach the tool \
         surface; refusing an action that would leave a team with no way to be driven"
            .to_string(),
    )
}

/// 项目路径 → 规范化后的团队根。
///
/// **调用契约：必须在阻塞池里调**（`canonicalize` 是 `std::fs`，红线 3）。本函数不自己
/// `spawn`，与 `plan_member_spawn` / `TeamManager` 的取舍一致 —— 谁在 async 上下文里，
/// 谁负责把同步 I/O 挪出去。
///
/// 三条都在这一层判，因为它们共用同一个 I/O：
/// ① 存在且是目录（否则成员 PTY 的 `cwd` 起不来）；
/// ② `canonicalize`（`..` / 符号链接在 `starts_with` 判据下会产生与肉眼相反的答案，红线 8）；
/// ③ 规范化后仍是绝对路径（Windows 的 `\\?\` 前缀由 `canonicalize` 自己给出，这里只复核）。
pub(crate) fn canonical_project_root(raw: &str) -> Result<PathBuf, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "project_path must not be empty".to_string(),
        ));
    }
    let path = Path::new(trimmed);
    let canonical = std::fs::canonicalize(path)
        .map_err(|err| AppError::Io(format!("project path {trimmed} is not usable: {err}")))?;
    if !canonical.is_dir() {
        return Err(AppError::InvalidInput(format!(
            "project path {trimmed} is not a directory"
        )));
    }
    Ok(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 恰好等于上限放行，多一个字节拒绝（闭区间，与 `delivery::ensure_message_fits` 同纪律）。
    #[test]
    fn the_initial_prompt_budget_is_a_rejection_not_a_truncation() {
        let exact = "x".repeat(INITIAL_PROMPT_MAX_BYTES);
        ensure_initial_prompt_fits(&exact).expect("恰好到上限必须放行");

        let over = "x".repeat(INITIAL_PROMPT_MAX_BYTES + 1);
        let err = ensure_initial_prompt_fits(&over).expect_err("超限必须拒绝");
        match err {
            AppError::InvalidInput(message) => {
                assert!(
                    message.contains(&format!("{INITIAL_PROMPT_MAX_BYTES}")),
                    "{message}"
                );
                assert!(
                    message.contains("Shorten"),
                    "文案要说下一步做什么：{message}"
                );
            }
            other => panic!("{other:?}"),
        }
    }

    /// 上限**不是** `team_send` 那 2 KiB：一条正常的工作项正文必须放得下。
    ///
    /// 反例（本用例挡的正是它）：顺手复用 `delivery::MESSAGE_MAX_BYTES` —— 那条是模型之间
    /// 的插话预算，用它当「这次要做什么」的上限会让大多数工作项直接派不出去。
    ///
    /// 写成 `const` 断言：两者的值都是编译期常量，`assert!` 会被 clippy 判成
    /// `assertions_on_constants`，而这里要的恰好就是「编译期就红」。
    #[test]
    fn the_initial_prompt_budget_is_larger_than_a_team_send_message() {
        const _: () = assert!(
            INITIAL_PROMPT_MAX_BYTES > crate::agent::team::delivery::MESSAGE_MAX_BYTES,
            "初始上下文的上限必须大于 team_send 的正文预算"
        );
    }

    /// 静置时间是有界的短暂停顿（不是秒级等待：建队是用户按下去就要看到结果的动作）。
    #[test]
    fn the_settle_delay_stays_under_a_second() {
        assert!(INITIAL_PROMPT_SETTLE <= Duration::from_millis(900));
        assert!(
            !INITIAL_PROMPT_SETTLE.is_zero(),
            "0 等于不静置，CLI 还没起来"
        );
    }

    // ─── 规范化项目根（原 `commands.rs` 的用例，随函数一起搬过来） ───

    /// 仓库根（`CARGO_MANIFEST_DIR` 是绝对路径且必然存在 —— 红线 13：不手写 POSIX 绝对路径）。
    const ROOT: &str = env!("CARGO_MANIFEST_DIR");

    /// 同一路径的两种写法（含尾分隔符）规范化后逐字相等。
    #[test]
    fn canonicalising_the_project_root_is_idempotent() {
        let root = canonical_project_root(ROOT).expect("manifest 目录可用");
        assert!(root.is_absolute(), "规范化后必须是绝对路径");
        assert_eq!(
            canonical_project_root(&root.to_string_lossy()).expect("再规范化一次"),
            root
        );
    }

    /// 空白 / 不存在 / 指向文件：三种都拒绝，且理由各自可读。
    #[test]
    fn unusable_project_roots_are_rejected() {
        let err = canonical_project_root("  ").expect_err("空路径必须拒绝");
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");

        let dir = tempfile::tempdir().expect("tempdir");
        let missing = dir.path().join("does-not-exist");
        canonical_project_root(&missing.to_string_lossy()).expect_err("不存在的路径必须拒绝");

        let file = dir.path().join("a-file");
        std::fs::write(&file, b"x").expect("fixture file");
        let err = canonical_project_root(&file.to_string_lossy()).expect_err("文件不是目录");
        assert!(
            matches!(err, AppError::InvalidInput(ref message) if message.contains("not a directory")),
            "实际：{err:?}"
        );
    }
}
