//! 启动计划：成员行 → `cwd` / `env` / `args` / `credentials_env` / `config_dir`（纯函数）。
//!
//! 把「执行层需要的全部」做成可直测的纯推导（[`plan_member_spawn`]）；组合根只负责
//! 「算计划 → 调 terminal 起 PTY」。端口在 [`super::ports`]，副作用映射在 [`super::effect`]。

use std::path::{Path, PathBuf};

use super::workspace::workspace_cwd;
use crate::agent::team::admission::{
    admission_for, needs_credentials_env, render_argv, AgentAdmission, ConfigDirSpec, RenderContext,
};
use crate::agent::team::identity;
use crate::agent::team::mcp::protocol::TOKEN_HEADER;
use crate::agent::team::options::options_for;
use crate::agent::team::types::{McpInjection, MemberRole, Team, TeamMember};
use crate::common::error::AppError;

/// MCP 配置里的 server 名（写进 `mcpServers` 的 key）。
///
/// 与 `neeko-report` 的 hook 名并列而不是复用：hook 与团队是两条流量、两套凭证
/// （design §3.1b），共用一个名字只会让配置看起来"只有一份"。
pub const TEAM_SERVER_NAME: &str = "neeko-team";

/// 一个成员进程的启动计划：**执行层需要的全部**，且没有多余字段。
///
/// 字段少是刻意的：`terminal::create_session` 收 `cwd` + `env`（不透明的键值对），
/// 启动参数由调用方拼进 shell 命令行 —— 计划里出现第三个东西就说明有职责跑错了层。
///
/// # 队长与成员的不对称（在 `args` 里）
///
/// 两种角色都会在 `args` 末尾拿到**角色 preamble**（`prompt_argv`）：起来之后它才知道
/// 自己是队长 / 成员、team_id 是什么、有哪些工具。差别只在**拒绝了谁**：
///
/// - 该 CLI 的 `prompt_argv` 为空且角色是队长 ⇒ **拒绝**（`lead_refusal`）：队长的第一个
///   动作（`team_status` / `task_create`）没有人能替它触发，空提示的队长就是一个不动的会话；
/// - 同样的 CLI 当**成员** ⇒ 照常起：它的第一条上下文可以由 `team_send` 带来。
///
/// 这就是同一个空模板在两个角色上得到两种回答的理由，也是不能把判据合并的原因。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpawnPlan {
    /// 进程工作目录（`Workspace` 的落地形态；worktree 已在计划期 canonicalize）。
    pub cwd: PathBuf,
    /// 注入子进程的身份 env（`identity::member_env` 的结果，**不含凭证**）。
    pub env: Vec<(String, String)>,
    /// 追加到启动命令行的参数（`McpInjection::Argv` 档的 MCP 配置 + 角色 preamble + 旁路开关）。
    ///
    /// # 位置契约（**唯一**组合点就是本类型的生产者）
    ///
    /// ```text
    /// args = resume 片段 ++ mcp_argv ++ prompt_argv ++ bypass_args
    /// ```
    ///
    /// **resume 片段必须在紧跟 program 的位置**：codex 的 `resume` 是子命令，追加到末尾
    /// 会被它当成 PROMPT（2026-11-11 实测）。旁路开关保持在 preamble **之后** ——
    /// 那个相对顺序是今天每一家 CLI 的参数解析都被实测过的形状，`resume = None` 时
    /// 必须逐字节等于旧输出。
    pub args: Vec<String>,
    /// 需要注入子进程的**凭证** env（与 [`Self::env`] 分开：那份是身份，这份含密）。
    ///
    /// # 为什么凭证可以进 env（唯一例外）
    ///
    /// 今天只有 `bearer_token_env_var` 这一族需要它：那台 CLI 的鉴权通道**就是** env，
    /// 而它的 argv 里只放 env **名字**（`-c mcp_servers.…bearer_token_env_var="NEEKO_TEAM_TOKEN"`）。
    /// 于是凭证会在 argv 的 `--mcp-config <json>`（其它档）与这里的 env 各出现一次 ——
    /// 两者的可见性差别是“同用户 `ps` / 同用户 `/proc`”，**都不出本机同用户边界**：
    /// Neeko 不会把成员进程的 env 或 argv 发给任何人，也不写进日志。
    ///
    /// 存在的前提是 `{{token_env}}` 在模板里：判据 [`admission::needs_credentials_env`]，
    /// 不靠 `agent_id` 分支（红线 15）。
    pub credentials_env: Vec<(String, String)>,
    /// `McpInjection::ConfigDir` 档的副作用计划（其余档 `None`）。
    ///
    /// 它是**计划**而不是副作用：建目录 / 镜像 / 跑 `mcp add` 全在组合根
    /// （`app::team_executor`），因为本域不做 I/O（红线 3）也不认识 `AppHandle`。
    pub config_dir: Option<ConfigDirPlan>,
}

/// 「重定向配置目录」档的**副作用计划**（唯一有 fs / 进程副作用的一步）。
///
/// 每个字段都对组合根是一道动作：`dir` → mkdir、`mirror_source` + `mirror` → 建符号链接、
/// `add_args` + `add_env` → 跑一次该 CLI 的 `mcp add`、`add_env` → 同时给 PTY（同一个
/// 目录必须是**同一个字符串**，否则 `mcp add` 写进去的配置 CLI 读不到）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfigDirPlan {
    /// 隔离目录（`{state_root}/team/{team}/{member}`；由调用方给的根推导）。
    pub dir: PathBuf,
    /// 目录内的配置文件名（清理与断言用；机制不解释其格式）。
    pub mcp_file: &'static str,
    /// 已渲染的 `mcp add` 参数（含端点与凭证）。
    pub add_args: Vec<String>,
    /// 跑 `mcp add` 时要带的 env（重定向变量 → 隔离目录）。
    ///
    /// 与 PTY 用的是**同一份**：`mcp add` 写进去的目录必须是 CLI 启动时读的那个。
    pub add_env: Vec<(String, String)>,
    /// 用户配置目录（镜像源；执行前 canonicalize，红线 8）。
    pub mirror_source: PathBuf,
    /// 要镜像的条目（数据来自准入表那一行）。
    pub mirror: &'static [&'static str],
}

/// 算出一个成员的启动计划。
///
/// # 失败即拒绝，不做降级
///
/// 四种拒绝都不是“暂时不支持的耐心问题”，而是**不能假装能跑**：
///
/// | 情形 | 为什么必须拒绝 |
/// | --- | --- |
/// | 该 CLI 没有 MCP 面（`omp` / `reasonix`） | 起得来也收不到任务（`channel = None`），花名册里多一个永远不动的成员 |
/// | 注入档未实现（`Subcommand` / `ConfigFile`） | 写用户全局配置需要备份 / 幂等 / 拆除，v1 一件都没有 |
/// | 模板里有渲染不了的占位符 | 拼错的 URL / 字面量 `{{token}}` 都会得到“起得来、连不上”的成员 |
/// | worktree 既不在团队根下、也不是**同一仓库**的工作树 | 红线 8：执行层要拿它当 cwd，产物会落到无人认领的项目里 |
///
/// # 参数
///
/// - `mcp_url`：团队 MCP 端点的完整 URL（含端口的 `/team/mcp`）。
/// - `token`：该成员的凭证**明文**（由 `TeamManager::issue_token` 取一次；本函数不签、不存）。
/// - `state_root`：Neeko 配置目录（`~/.neeko`）。隔离配置目录落在
///   `{state_root}/team/{team}/{member}` —— 根**由调用方给**，因为「Neeko 的状态放在哪」
///   是组合根的事实，不是团队域的事实（域里硬编码 `std::env::temp_dir()` 会让 macOS 上的
///   成员配置被系统清理进程当垃圾删掉）。
/// - `member_count`：该团队**当前已有成员数（不含队长）**，用来算「这个队还允许谁」
///   （[`options_for`]）。由调用方从 `TeamManager` 的花名册取 —— 执行层不读库（本模块
///   只做纯推导 + `canonicalize`）。
/// - `resume_argv`：续接片段（来自会话域，见
///   [`crate::conversation::adapters::resume_argv_for`]）。**不是**准入事实：
///   它回答「接着哪个对话」，而准入表回答「这个 CLI 怎么被拉起来」。位置由本函数决定
///   （紧跟 program，见 [`SpawnPlan::args`]），`None` = 新开一个空白对话。
pub fn plan_member_spawn(
    team: &Team,
    member: &TeamMember,
    mcp_url: &str,
    token: &str,
    state_root: &Path,
    member_count: u32,
    resume_argv: Option<&[String]>,
) -> Result<SpawnPlan, AppError> {
    if member.team_id != team.id {
        return Err(AppError::InvalidInput(format!(
            "member {} belongs to team {}, not {}",
            member.id, member.team_id, team.id
        )));
    }

    let admission = admission_for(&member.agent_id).ok_or_else(|| {
        AppError::Unsupported(format!(
            "agent `{}` has no admission row, so its launch cannot be planned",
            member.agent_id
        ))
    })?;

    // 「起得来但用不了」的条件在 `team_spawn` 已经早拒过一次（不留下永远不动的成员
    // 行）；这里再问一次是**执行前确认**：成员行可以被重新启动 / 被别的路径写进库，
    // 而判据只该有一份（`AgentAdmission::launch_refusal` / `lead_refusal`）。
    // 「队长比成员多一条」的那一条也在这里 —— 两个角色因此走**同一条**执行路径。
    if let Some(why) = refusal_for(member.role, admission) {
        return Err(AppError::Unsupported(why));
    }

    // 角色 preamble：让被拉起的 CLI 知道自己是团队里的谁（否则它就是一个裸 CLI ——
    // 「不知道自己是队长」正是团队跑不起来的那个故障）。成员清单只给队长版用，且必须与
    // `team_spawn` / `team_options` **同一份判据**：池内的可启动者（`options_for`），
    // 而不是全部可启动者 —— 向队长广告一个池外的 CLI，等于让它挑一个永远被拒的选项。
    // persona（成员行上的快照）附加在骨架之后；`None` 时逐字节等于旧输出。
    let options = options_for(team, member_count);
    let preamble = identity::with_persona(
        identity::preamble(member.role, team, member, &options.members),
        member.persona.as_ref().map(|p| p.preamble.as_str()),
    );
    let ctx = RenderContext::new(
        mcp_config_json(mcp_url, token),
        mcp_url,
        token,
        Some(&preamble),
    );

    // 凭证 env：**只**在模板引用了 `{{token_env}}` 时注入（判据在数据上，不在 CLI 名上）。
    let credentials_env = if needs_credentials_env(admission.mcp_argv) {
        vec![(identity::TEAM_TOKEN_ENV.to_owned(), token.to_owned())]
    } else {
        Vec::new()
    };

    // 团队共享区的**路径**在这里算好（进 env；目录本身由组合根在起进程前创建）。
    // 必须与组合根的 provisioning 同一个 state_root —— 管理器对 artifacts 的路径校验、
    // 成员 env 里的 `NEEKO_TEAM_SHARE_DIR`、磁盘上真实创建的目录，三者是同一个字符串。
    let share_dir = crate::common::paths::team_share_dir_under(state_root, &team.id);

    // resume 片段是**第一个**参数：codex 的 `resume` 是子命令，必须紧跟 program
    // （追加到末尾会被当成 PROMPT —— 2026-11-11 实测）。它是会话域来的事实（「接着哪个
    // 对话」），不是准入表的一部分，所以只在这里并入，不与 `mcp_argv` / `prompt_argv` 混排。
    let mut args: Vec<String> = resume_argv.map(<[String]>::to_vec).unwrap_or_default();
    let config_dir = match admission.mcp_injection {
        McpInjection::Argv => {
            args.extend(render_argv(admission.mcp_argv, &ctx)?);
            None
        }
        // 启动参数为空：这条 CLI 的 MCP 配置不是从命令行进去的，而是它自己的 `mcp add`
        // 写进**重定向后的**配置目录。
        McpInjection::ConfigDir => {
            let spec = admission.config_dir.ok_or_else(|| {
                AppError::Unsupported(format!(
                    "agent `{}` is marked as config-directory injection but the admission table \
                     carries no facts for it",
                    member.agent_id
                ))
            })?;
            Some(config_dir_plan(team, member, spec, &ctx, state_root)?)
        }
        // `launch_refusal` 已经把这两档拒了；到这里说明数据在两处之间漂了，
        // 拒绝而不是拿空参数起一个哑巴成员。
        other => {
            return Err(AppError::Unsupported(format!(
                "agent `{}` injects MCP via {other:?}, which this planner cannot turn into a \
                 launch",
                member.agent_id
            )))
        }
    };

    // 角色 preamble 追加在**末尾**：前面是「怎么连上工具面」，这里是「你在这个队里是谁」。
    // 两个位置都合法，选末尾是为了让注入档的参数保持一个连续前缀（排查时肉眼可比对）。
    // 空模板 ⇒ 空 vec ⇒ 该 CLI 拿不到这段文本（成员侧可接受，队长侧上面已拒）。
    args.extend(render_argv(admission.prompt_argv, &ctx)?);

    // 旁路开关在**最后**：`Bypass` 是 per-CLI 数据（红线 15），而位置由本函数决定 ——
    // 组合根只负责 `[program] ++ args`，它不再知道任何 argv 顺序。
    args.extend(admission.bypass_args(member.approval_policy));

    Ok(SpawnPlan {
        cwd: resolve_cwd(team, member)?,
        // 身份 env 与凭证刻意分开：env 会进 `/proc/<pid>/environ` 与子进程继承，
        // 凭证明文只出现在启动参数的 MCP 配置里（`ConfigDir` 档则是那个隔离目录里的
        // `mcp.json`）。唯一的例外是 `bearer_token_env_var` 那一族，见
        // [`SpawnPlan::credentials_env`] 的文档。
        env: identity::member_env(&member.team_id, &member.id, &share_dir),
        args,
        credentials_env,
        config_dir,
    })
}

/// 角色 → 该问哪一条准入判据（**选路**，不是重写判据）。
///
/// 队长比成员多一条前置：它必须在启动时就收到角色 preamble（`prompt_argv` 非空），
/// 因为队长的第一个动作没有人能替它触发。两条判据本身都在准入表里
/// （[`AgentAdmission::launch_refusal`] / [`AgentAdmission::lead_refusal`]，后者复用前者），
/// 所以这里只有 `match`，没有任何一句复制的逻辑。
pub(super) fn refusal_for(role: MemberRole, admission: &AgentAdmission) -> Option<String> {
    match role {
        MemberRole::Lead => admission.lead_refusal(),
        MemberRole::Worker => admission.launch_refusal(),
    }
}

/// `McpInjection::ConfigDir` 档的副作用计划。
///
/// 两件事在这里定形（之后组合根只执行、不再判断）：
/// - **目录**：`{state_root}/team/{team}/{member}`，两段都过 [`path_segment`]；
/// - **重定向 env**：`(spec.env, dir)`，`mcp add` 与 PTY 用同一份（同一个字符串身份）。
fn config_dir_plan(
    team: &Team,
    member: &TeamMember,
    spec: ConfigDirSpec,
    ctx: &RenderContext,
    state_root: &Path,
) -> Result<ConfigDirPlan, AppError> {
    let home = dirs::home_dir().ok_or_else(|| {
        AppError::Unsupported(
            "the user's home directory cannot be resolved, so the CLI's own config directory \
             cannot be mirrored into an isolated one"
                .to_string(),
        )
    })?;
    let dir = state_root
        .join("team")
        .join(path_segment(&team.id))
        .join(path_segment(&member.id));
    Ok(ConfigDirPlan {
        mcp_file: spec.mcp_file,
        add_args: render_argv(spec.add_argv, ctx)?,
        // 同一个目录必须是**同一个字符串**：`mcp add` 写的地方与 PTY 读的地方。
        add_env: vec![(spec.env.to_owned(), dir.to_string_lossy().to_string())],
        dir,
        mirror_source: home.join(spec.home_subdir),
        mirror: spec.mirror,
    })
}

/// 把 id 变成一个安全的**目录名**。
///
/// 成员名来自模型（`team_spawn` 的 `name`），只保证了不含 `@` 与控制字符 —— `/`、空格、
/// `:` 都在允许范围内，而它们会把目录名变成路径或非法的 Windows 名。空 / `.` / `..`
/// 会让 `create_dir_all` 落到意料之外的位置，所以统一换成一个显式占位。
pub(super) fn path_segment(value: &str) -> String {
    const MAX_CHARS: usize = 96;
    let mut out: String = value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if out.is_empty() || out == "." || out == ".." {
        return "member".to_string();
    }
    if out.chars().count() > MAX_CHARS {
        out.truncate(MAX_CHARS);
    }
    out
}

/// MCP 配置 JSON（streamable HTTP + header 凭证）。
///
/// 用 `serde_json` 构造而不是拼字符串：端点 URL 与 token 都是外部输入，拼字符串是最容易
/// 在引号上出事的地方。`type: "http"` 是各家 CLI 共用的 streamable-HTTP 写法；
/// header 名取自 `mcp::protocol::TOKEN_HEADER`（**单一源**：端点读 header、这里写 header）。
#[must_use]
pub fn mcp_config_json(mcp_url: &str, token: &str) -> String {
    serde_json::json!({
        "mcpServers": {
            TEAM_SERVER_NAME: {
                "type": "http",
                "url": mcp_url,
                "headers": { TOKEN_HEADER: token },
            }
        }
    })
    .to_string()
}

/// 成员进程的 cwd（[`workspace_cwd`] 的成员视图）。
fn resolve_cwd(team: &Team, member: &TeamMember) -> Result<PathBuf, AppError> {
    workspace_cwd(&team.project_path, &member.workspace)
}
