//! 成员执行者的端口实现（[`PtyMemberExecutor`]）：spawn / deliver / close 的编排。

use tauri::{AppHandle, Manager};

use crate::agent::team::admission;
use crate::agent::team::delivery::{self, DeliveryRoute};
use crate::agent::team::execution::{self, MemberExecutor, SpawnPlan};
use crate::agent::team::types::{Team, TeamMember};
use crate::common::error::AppError;
use crate::terminal::launch::TerminalLaunch;
use crate::AppStateWrapper;

use super::provisioning::{discard_config_dir, ensure_share_dir, provision_config_dir};

/// 成员 PTY 的初始尺寸（成员没有 UI 视图，给一个够用的默认值；要改走 `resize_session`）。
const MEMBER_COLS: u16 = 120;
const MEMBER_ROWS: u16 = 32;

/// 生产执行者：只持 `AppHandle`，其余状态在调用时从 Tauri 托管状态取。
///
/// 只持 `AppHandle`（不 clone 各 manager）是为了避免「服务器状态里再装一份 AppState」那种
/// 环：端点自己就挂在 `AppStateWrapper` 上。
pub struct PtyMemberExecutor {
    app: AppHandle,
}

impl PtyMemberExecutor {
    /// 由组合根构造（它才有 `AppHandle`）。
    #[must_use]
    pub const fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

#[async_trait::async_trait]
impl MemberExecutor for PtyMemberExecutor {
    async fn spawn(
        &self,
        member_id: &str,
        token: &str,
        resume_argv: Option<Vec<String>>,
    ) -> Result<String, AppError> {
        let state = self.app.state::<AppStateWrapper>();

        // 端点没起来时**拒绝**：给成员一个空 URL 等于让它「起来了但连不上工具面」，
        // 而那种状态在花名册上看起来和正常成员一样。
        let endpoint = state.team_endpoint_url().ok_or_else(|| {
            AppError::Unsupported(
                "team mcp endpoint is not running; refusing to start a member that could not \
                 reach the tool surface"
                    .to_string(),
            )
        })?;

        // 成员行与团队行都是内存镜像（`TeamManager` 的锁内无 I/O）。
        let (member, team) = member_and_team(&state, member_id)?;
        // 环境是**项目**的事实，不是团队的：`Team` 不持凭证，只持久化「哪个项目」与
        // 「工作区根」。来源判定是纯函数（`execution::environment_source`），这里只读结果：
        //
        // | 变体 | 何时 | 怎么查 |
        // | --- | --- | --- |
        // | `ProjectId` | v16 之后的写入（主路径）| 按 id 精确查表 |
        // | `LegacyPath` | v15 及更早的行（空 id）| 退回路径前缀反查 |
        //
        // 反查失败 = 团队根不属于任何项目 ⇒ 拒绝（不降级成 Local，见 `project_environment_for_path`
        // 的文档）。旧行 + 工作树是已知会失败的那一类：那是旧数据缺了「项目归属」。
        let environment = match execution::environment_source(&team) {
            execution::EnvironmentSource::ProjectId(id) => state.project_environment(&id)?,
            execution::EnvironmentSource::LegacyPath(path) => {
                state.project_environment_for_path(&path).await?
            }
        };

        // 可执行程序名一次算出（含用户覆盖）：隔离目录的 `mcp add` 与 PTY 必须是**同一个**
        // 程序，否则会出现“配置写给了 A、成员跑的是 B”。
        let program = program_for(&state, &member.agent_id)?;

        // 计划：`canonicalize` 是 I/O ⇒ 阻塞池（红线 3）。纯函数本身在 `execution`。
        // 成员行按值搬进闭包；隔离配置目录的根由**组合根**给（Neeko 自己的状态目录）。
        //
        // 花名册计数（不含队长）**现在**从内存镜像取一次：队长的 preamble 只广告
        // 「这个队允许谁」（`options_for`），而执行层不许在闭包里读库。
        let member_count = state.team_manager.member_count(&team.id);
        // 团队行下面的 plan 闭包按值搬走 `team`（成员行同理）：它还要的两个事实在这里先取。
        let team_project_id = team.project_id.clone();
        // 工作区身份的另一半（v23）：团队的根**就是**它的 Workspace 单元，成员可能在其中
        // 某个子目录里跑 —— 那是进程 cwd，不改变「这条会话属于哪个单元」。
        let team_workspace_worktree = team
            .workspace_worktree
            .as_ref()
            .map(|path| path.to_string_lossy().to_string());
        // `team` 整行走进了下面的 plan 闭包（按值），归属要用的两个字段先取出来。
        let team_id_for_attribution = team.id.clone();
        let member_for_plan = member.clone();
        let endpoint_for_plan = endpoint.clone();
        let token_for_plan = token.to_owned();
        let resume_for_plan = resume_argv;
        let state_root = state.storage_manager.get_config_dir().to_path_buf();
        // 共享区的创建在 plan 之后（见下）：root 先克隆一份给 plan 闭包，本函数留下
        // 原件继续用 —— 两个消费点必须拿到**同一个**根。
        let state_root_for_plan = state_root.clone();
        let plan = state
            .runtime
            .spawn_blocking(move || {
                execution::plan_member_spawn(
                    &team,
                    &member_for_plan,
                    &endpoint_for_plan,
                    &token_for_plan,
                    &state_root_for_plan,
                    member_count,
                    resume_for_plan.as_deref(),
                )
            })
            .await
            .map_err(|err| AppError::Unknown(format!("member spawn planning failed: {err}")))??;

        let SpawnPlan {
            cwd,
            env,
            args,
            credentials_env,
            config_dir,
        } = plan;

        // 隔离配置目录：唯一有 fs / 进程副作用的一步（红线 3 ⇒ 阻塞池）。
        let config_dir = match config_dir {
            Some(cfg) => {
                let program = program.clone();
                let cfg_for_provision = cfg.clone();
                let environment_for_provision = environment.clone();
                state
                    .runtime
                    .spawn_blocking(move || {
                        provision_config_dir(
                            &cfg_for_provision,
                            &program,
                            &environment_for_provision,
                        )
                    })
                    .await
                    .map_err(|err| {
                        AppError::Unknown(format!(
                            "provisioning the member config directory failed: {err}"
                        ))
                    })??;
                Some(cfg)
            }
            None => None,
        };

        // 团队共享区：成员启动**之前**创建（失败即拒绝启动 —— 成员拿着一个不存在的
        // 路径交接，症状是「文件写丢了」而不是任何报错）。与成员隔离配置目录同一个
        // state_root（`paths::team_share_dir_under` 是唯一拼装）；create_dir_all 幂等。
        // I/O ⇒ 阻塞池（红线 3）。
        {
            let team_id_for_share = member.team_id.clone();
            let root_for_share = state_root.clone();
            state
                .runtime
                .spawn_blocking(move || ensure_share_dir(&root_for_share, &team_id_for_share))
                .await
                .map_err(|err| {
                    AppError::Unknown(format!("creating the team share area failed: {err}"))
                })??;
        }

        // 启动 argv = 程序 + **执行层算好的整段参数**（resume → MCP → preamble → 旁路）。
        // 顺序只在一个地方定（`execution::plan_member_spawn`）：组合根不再认识 argv 的语义，
        // 否则同一份顺序会有两份实现（而它们只在某一家 CLI 上分叉）。
        let argv = launch_argv(program, args);
        let cwd_str = cwd.to_string_lossy().to_string();

        // 三份 env 合流：身份 → 凭证 → 配置目录重定向。
        // 前两份刻意分开（`SpawnPlan` 的文档），这里只是它们最终的同一张表。
        let mut extra_env = env;
        extra_env.extend(credentials_env);
        if let Some(cfg) = &config_dir {
            extra_env.extend(cfg.add_env.iter().cloned());
        }

        // 登记信息：成员会话要出现在侧栏，就得带原生事实（地址 + 运行根 + agent）。
        //
        // 地址取**团队所属项目的该工作区**（`(project_id, workspace_worktree)`）：团队的根
        // 就是它的 Workspace 单元，成员可能在其中某个子目录里跑 —— 那是进程 cwd，不改变
        // 「这条会话属于哪个单元」。登记里丢掉工作树维度（曾固定写 `None`）会让
        // `entry.cwd` 与 `entry.workspace` 互相矛盾：按 cwd 该是工作树单元，按 `workspaceKey`
        // 却被登记在主仓行下（侧栏分组错、历史归属错）。
        // 旧库行（v16 之前，`project_id` 为空）仍按空地址登记：侧栏不会为它编一条归属，
        // 但会话本身照常工作。
        let registration = crate::live_sessions::wiring::pty::TerminalRegistration {
            workspace: crate::common::git::WorkspaceSession::of(
                team_project_id,
                team_workspace_worktree,
            ),
            cwd: cwd_str.clone(),
            agent_id: Some(member.agent_id.clone()),
            // 归属在**起进程那一刻**写入（唯一 100% 已知的时刻）：花名册的「有没有活会话」
            // 与 `team_send` / `team_close` 的目标都从这里查，团队行上不再有句柄副本。
            attribution: crate::live_sessions::SessionAttribution::TeamMember {
                team_id: team_id_for_attribution,
                member_id: member_id.to_owned(),
            },
        };
        let launch = TerminalLaunch {
            cols: MEMBER_COLS,
            rows: MEMBER_ROWS,
            shell: None,
            // 成员是 argv 启动（不是任务终端的 shell 一行）。
            command: None,
            resume_from: None,
            // **Argv 形态**：不经 shell，`--mcp-config` 里的 JSON 引号原样送达（红线 2）。
            argv: Some(argv),
            extra_env,
        };

        let session = match state
            .terminal_router
            .create_session(
                &environment,
                &registration,
                // 成员的工作树就是它的 Workspace 根（项目级产物落在同一处）。
                &cwd_str,
                launch,
                self.app.clone(),
            )
            .await
        {
            Ok(session) => session,
            Err(err) => {
                // 起进程失败：隔离目录里已有一份带 token 的 `mcp.json`，必须删掉
                // （成功时才留给成员读，见模块文档的归属表）。
                discard_config_dir(&state, config_dir).await;
                return Err(err);
            }
        };

        log::info!(
            "[agent-team] member {member_id} started in session {}",
            session.id
        );
        // 句柄**只作为本次调用的返回值**存在（「起完立刻开 tab」用一次）；
        // 之后要问「它在哪」一律走 `live_sessions`（归属已在登记时写入）。
        Ok(session.id)
    }

    async fn deliver(&self, member_id: &str, message: &str) -> Result<(), AppError> {
        let state = self.app.state::<AppStateWrapper>();
        let member = state
            .team_manager
            .member(member_id)
            .ok_or_else(|| AppError::NotFound(format!("member {member_id}")))?;

        // 通道选择是执行层策略（`delivery::route` 是纯函数，三档由数据决定）；
        // **提交形态**是成员那台 CLI 的实测事实（`PtySubmit`，从准入表取出）—— 投递层不认识 CLI。
        // 不可投递的通道在这里拿到**可行动**的拒绝理由，而不是静默成功。
        let submit = admission::pty_submit_for(&member.agent_id);
        let plan = match delivery::route(member.channel, submit, message) {
            DeliveryRoute::Pty(plan) => plan,
            DeliveryRoute::Unsupported(why) => return Err(AppError::Unsupported(why.to_owned())),
        };

        // 目标句柄问注册表（红线 17）：团队行上没有可陈旧的副本，所以「有一条死句柄」
        // 这种状态在这里不可表达 —— 没有活会话就是一句话说明得清的 `Unsupported`。
        let terminal_id = state
            .live_sessions
            .live_session_for_member(&member.team_id, member_id)
            .ok_or_else(|| {
                AppError::Unsupported(format!(
                    "member `{member_id}` has no live pty session right now (it was never \
                     started, it exited, or it was sealed), so the message cannot be written to \
                     its stdin"
                ))
            })?;

        // 投递 = emit + 150ms 等待 ⇒ 阻塞池（红线 3）。
        let app = self.app.clone();
        state
            .runtime
            .spawn_blocking(move || delivery::deliver_via_pty(&app, &terminal_id, &plan))
            .await
            .map_err(|err| AppError::Unknown(format!("delivering to member failed: {err}")))?
    }

    /// **请求**关掉成员的 PTY 会话（**只关进程**；状态迁移由调用方做，design §7.1）。
    ///
    /// # 返回 `Ok` 只保证 kill 已发出（**不是**「进程已消失」）
    ///
    /// `TerminalRouter::close_session` 是 remove-then-close 的形态：会话立刻从表里摘掉，而
    /// PTY 的收尾在它自己的线程里完成（SSH 只是摘监听器）。所以「归档成员 + 撤凭证」可能先于
    /// 「进程真的消失」发生 —— 这**不影响**正确性（凭证撤掉之后它再也调不动工具），但任何
    /// 面向用户的说明都不得写成「进程已关」（`execution::close_notes` 里有一条讲这件事）。
    ///
    /// 不改成「等到进程消失」是刻意的：那会让每一次 `team_close` 变成一个可能卡住的操作，
    /// 而它换来的保证并不属于安全性质。
    ///
    /// # 红线 1：走既有的 `TerminalRouter`
    ///
    /// 团队域不持有 `PtyHandle`，也不该持有：`SessionOwner`（Local / WSL / SSH）的路由是
    /// terminal 域的事实，绕过去自己找 handle 就会得到一套只对 Local 成立的关闭逻辑。
    ///
    /// # 幂等（端口契约，见 `MemberExecutor::close` 的文档）
    ///
    /// - `terminal_id = None`：成员从未起来，本来就没进程 ⇒ `Ok`；
    /// - 会话已经不在了：`close_session` 自己就是 remove-then-close 的幂等形态（找不到
    ///   只 warn 不报错）⇒ `Ok`。
    ///
    /// 不把「已经不在」报成错误是刻意的：整队关闭必须可重试，而一个已经死透的成员每次重试
    /// 都返回同一条错误会让队长永远卡在同一个点上。
    async fn close(&self, member_id: &str) -> Result<(), AppError> {
        let state = self.app.state::<AppStateWrapper>();
        let member = state
            .team_manager
            .member(member_id)
            .ok_or_else(|| AppError::NotFound(format!("member {member_id}")))?;
        let Some(terminal_id) = state
            .live_sessions
            .live_session_for_member(&member.team_id, member_id)
        else {
            log::info!("[agent-team] member {member_id} has no live pty session; nothing to close");
            return Ok(());
        };

        // `close_session` 不阻塞调用线程（Local 在后台线程收 PTY，SSH 只摘监听器），
        // 所以这里不需要再进阻塞池。
        state
            .terminal_router
            .close_session(&terminal_id, Some(&self.app));
        log::info!("[agent-team] member {member_id} pty session {terminal_id} closed");
        Ok(())
    }
}

/// 成员行 + 它的团队行（两者都在 `TeamManager` 的内存镜像里）。
///
/// 团队行是必需的一半：环境由 `team.project_id`（v15 及更早的行退回 `team.project_path`）
/// 决定，而 `member` 只带 `team_id`。
fn member_and_team(
    state: &AppStateWrapper,
    member_id: &str,
) -> Result<(TeamMember, Team), AppError> {
    let member = state
        .team_manager
        .member(member_id)
        .ok_or_else(|| AppError::NotFound(format!("member {member_id}")))?;
    let team = state
        .team_manager
        .team(&member.team_id)
        .ok_or_else(|| AppError::NotFound(format!("team {}", member.team_id)))?;
    Ok((member, team))
}

/// 成员的启动 argv：`[program] ++ plan.args`。
///
/// 程序名来自该 agent 的**已注册配置**（`AgentManager`，含用户覆盖），不是 id —— 拿 id
/// 当程序名猜是最容易在自定义 agent 上静默失败的做法。
///
/// 除了程序名，这里**不再拼接任何参数**：`resume` 片段的位置、MCP 注入、角色 preamble
/// 与旁路开关的相对顺序都是执行层的事实（`execution::plan_member_spawn` 是唯一组合点）。
/// 在这一层再判一次 `approval_policy` 会让同一份顺序有两个所有者。
fn launch_argv(program: String, args: Vec<String>) -> Vec<String> {
    let mut argv = Vec::with_capacity(args.len() + 1);
    argv.push(program);
    argv.extend(args);
    argv
}

/// `AgentConfig.id` → 可执行程序名（读 `AgentManager`，含用户覆盖）。
///
/// 查不到就拒绝：**不要**拿 id 当程序名猜。
fn program_for(state: &AppStateWrapper, agent_id: &str) -> Result<String, AppError> {
    let manager = state.agent_manager.lock().map_err(AppError::from)?;
    manager
        .get_agent(agent_id)
        .map(|config| config.command.clone())
        .filter(|command| !command.trim().is_empty())
        .ok_or_else(|| {
            AppError::Unsupported(format!(
                "agent `{agent_id}` is not a registered agent config with a launchable command, \
                 so a member cannot be started for it"
            ))
        })
}
