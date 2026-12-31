//! 准入事实类型与判定：`AgentAdmission` / `ConfigDirSpec` / `McpTransport` 与占位符常量。
//!
//! 数据表与查表在 [`super::table`]，
//! 模板渲染在 [`super::render`]，面板能力面在 [`super::capability`]。

use crate::agent::team::delivery::PtySubmit;
use crate::agent::team::types::{ApprovalPolicy, McpInjection, ResultChannel};

/// `mcp_argv` / `ConfigDirSpec::add_argv` 模板里的占位符：执行层把它替换成 MCP 配置 JSON
/// （含端点与成员 token）。
///
/// 放在数据侧（而不是执行层）：模板是**这台 CLI 的事实**，替换是执行层的动作。
/// 两侧引用同一个常量，改占位符时编译器会追着改。
pub const MCP_CONFIG_PLACEHOLDER: &str = "{{mcp_config}}";

/// 占位符：团队 MCP 端点 URL（`--url <url>` 那一族要它）。
pub const MCP_URL_PLACEHOLDER: &str = "{{url}}";

/// 占位符：成员凭证**明文**（可以嵌在更长的一段里，例如 `x-neeko-team-token={{token}}`）。
pub const TOKEN_PLACEHOLDER: &str = "{{token}}";

/// 占位符：凭证 env 的**名字**（`bearer_token_env_var` 那一族只收名字，值从 env 读）。
///
/// 它渲染出的一定是 [`TEAM_TOKEN_ENV`] —— 同一个名字在模板、`credentials_env` 的 key
/// 与端点读到的 header 值三处重合，所以不允许任何一处手写字面量。
pub const TOKEN_ENV_PLACEHOLDER: &str = "{{token_env}}";

/// 占位符：角色 preamble 的整段文本（[`crate::agent::team::identity::preamble`] 的产物）。
///
/// 只出现在 [`AgentAdmission::prompt_argv`] 里。它与 MCP 那四个占位符分开是有理由的：
/// 那四个描述**怎么连上工具面**，这一个描述**它在这个团队里是谁** —— 前者错了连不上，
/// 后者错了会连上一个不知道自己要干什么的 agent。
pub const PREAMBLE_PLACEHOLDER: &str = "{{preamble}}";

/// `prompt_argv` 的诚实面：**只验了参数解析**，没跑过完整会话。
///
/// 为什么必须说出来：参数被接受 ≠ 该 CLI 真的把这段文本当系统提示用。这条与矩阵里
/// 其它 B 级证据同一性质，会原样进 `team_spawn` 的工具返回（队长据此判断能信多少），
/// 所以它是**数据行里的一条字符串**，不是注释。
pub const PREAMBLE_UNVERIFIED: &str =
    "preamble argv was verified by argument parsing only, not by a full session";

/// 一个内置 agent 的准入事实。**全部来自 P0 实测**，逐字段注明证据来源。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AgentAdmission {
    /// `AgentConfig.id`（`agent/builtin/providers.rs`）。
    pub agent_id: &'static str,
    /// 是否上报 `turn_completed`（决定 L1 有没有机器信号）。
    pub hooks: bool,
    /// MCP 配置怎么塞给它。
    pub mcp_injection: McpInjection,
    /// MCP 客户端吃什么传输（`None` = 未知或不可用）。
    pub transport: Option<McpTransport>,
    /// `approval_policy = Bypass` 时追加的参数（per-CLI 数据，通用模块禁止按名分支）。
    pub bypass_args: &'static [&'static str],
    /// `McpInjection::Argv` 档的**启动参数模板**，含 [`MCP_CONFIG_PLACEHOLDER`]。
    ///
    /// 非 `Argv` 档为 `&[]` —— 不是"暂时留空"，而是那一档**不用启动参数**：
    /// `ConfigDir` 靠它自己的 `mcp add` 写隔离目录，`Subcommand` 写用户全局配置，
    /// `ConfigFile` 靠写配置文件。执行层据此拒绝，而不是拿一个空模板静默启动一个连不上
    /// 工具面的成员。
    pub mcp_argv: &'static [&'static str],
    /// `McpInjection::ConfigDir` 档的四个事实（其余档为 `None`）。
    ///
    /// 两处必须同时成立才算自洽：档位是 `ConfigDir` ⇒ 这里有值；档位不是 ⇒ 这里是 `None`。
    /// 判据在 `config_dir_facts_live_exactly_on_the_config_dir_rows`。
    pub config_dir: Option<ConfigDirSpec>,
    /// 把一行字变成**一次提交**的形态 —— 每 CLI 的实测事实（红线 15 同族）。
    ///
    /// # 为什么是数据，而不是投递层里的一个分支
    ///
    /// `research/00-evidence.md` §2 的证据是 codex 0.167.0 的 TUI 源码：它开着 bracketed
    /// paste，且内置 paste-burst——窗口内的回车被当成「粘贴里的换行」。躲开它的唯一稳定
    /// 办法是把正文声明成一次**显式粘贴**（`ESC[200~ … ESC[201~`），而那串字节对不认这个
    /// 转义的 TUI 是灾难（它们会把 ``ESC[200~`` 当字面量插进输入框）。
    ///
    /// 所以这里**没有默认值可偷懒**：只有「实测过能用」的那一行才填非 [`PtySubmit::Plain`]，
    /// 别的行保持与改动前逐字节相同。判据
    /// `codex_uses_bracketed_paste_and_everyone_else_is_plain`。
    ///
    /// 与 `channel` 的边界：`channel` 是「怎么把字节**送到**对方」（CLI 成员一律 `Pty`），
    /// 本字段是「送到之后怎么让它**提交**」。两者可独立变化，且都不按 agent 名分支。
    pub pty_submit: PtySubmit,
    /// 启动时把**角色 preamble** 交给该 CLI 的 argv 模板（含 [`PREAMBLE_PLACEHOLDER`]）。
    ///
    /// 空 = 这条 CLI 无法接收初始系统提示 ⇒ **不能当队长**（见
    /// [`AgentAdmission::lead_refusal`]）：起来一个不知道自己该干什么的队长，比在起进程之前
    /// 拒绝更糟 —— 用户会以为团队已经在干活。
    ///
    /// 成员侧空清单**不拒绝**：成员的第一条上下文可以由 `team_send` 带来，而队长不行
    /// （队长的第一个动作没有人能替它触发）。这个不对称是刻意的。
    ///
    /// 每一行都是**实测过的形态**（`--append-system-prompt` 那族 / codex 的位置参数 /
    /// opencode 的 `--prompt`），验法见该行的 `unverified` 与
    /// `the_preamble_argv_only_uses_normalised_placeholders`。
    pub prompt_argv: &'static [&'static str],
    /// 仍未实测确认的点。**必须诚实列出**，会原样进工具返回给队长。
    pub unverified: &'static [&'static str],
}

/// 「重定向配置目录」注入所需的**per-CLI 事实**（红线 15：只许挂在该 CLI 自己那一行）。
///
/// 为什么不是一个可复用的机制里带 CLI 名分支：这五项每一项都是实测出来的事实
/// （`PI_CODING_AGENT_DIR` 这个变量名、`mcp.json` 这个文件名、`--header` 收 `KEY=VALUE`
/// 这个语法、`~/.pi/agent` 这个默认目录、哪几个条目要镜像）。换一个 CLI 当第三档成员时，
/// 需要的是**加一行数据**，而不是在新代码里加一个 `if`。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfigDirSpec {
    /// 重定向用的环境变量名（该 CLI 的事实）。
    pub env: &'static str,
    /// 目录内的配置文件名（用于测试断言与清理，机制不解释其格式）。
    pub mcp_file: &'static str,
    /// 用该 CLI 自己的写配置命令（模板占位符同 `Argv`）。
    ///
    /// **语法是数据**：`--header KEY=VALUE` 与 `--header KEY: VALUE` 是两台 CLI 的事实，
    /// 写错了 CLI 会直接报错（`pi` 实测如此）—— 所以它只能是行里的一串字面量。
    pub add_argv: &'static [&'static str],
    /// 用户配置目录（**家目录相对路径**；重定向 env 的默认值就是它）。
    ///
    /// 隔离目录里要镜像的源。用家目录相对路径而不是绝对路径：数据表是 `static`，
    /// 而家目录是宿主环境事实，只能在执行期拼。
    pub home_subdir: &'static str,
    /// 从用户配置目录镜像到隔离目录的条目（缺失即跳过，**用符号链接而不是复制**，
    /// 因此凭据不会多出一份拷贝；Windows 未开开发者模式时的退化见
    /// `crate::app::team_executor` 的镜像文档）。
    ///
    /// # 只镜像**只读**的条目（实测教训）
    ///
    /// 该 CLI 会**写**的东西一律不列：会话（`sessions/`）、它会自己安装的依赖（`npm/`）、
    /// 下载的二进制（`bin/`）、模型缓存（`models-store.json`）、以及它要写的 MCP 配置本身
    /// （`mcp_file`）。符号链接会把写入透传给用户自己的目录 —— 那正是本档要避免的事。
    /// 两条附带后果，都是可接受的：
    /// - 成员首次启动会自建这些状态（`pi` 实测会在隔离目录里跑一次 `npm install`，约 10s）；
    /// - 会话历史因此天然与用户自己的历史分开（design §7.3 的同一判据）。
    pub mirror: &'static [&'static str],
}

impl AgentAdmission {
    /// 是否有可用的 MCP 面（注入方式与传输**两者都在**才算）。
    ///
    /// 两个条件缺一不可：知道怎么注入但没有传输 = 配置写出去了但客户端连不上；
    /// 有传输但不会注入 = 客户端根本不知道有这个 server。任一种都是「发不进去」。
    ///
    /// 这里 `matches!(…is_implemented())` 就是「有**已实现**的传输」—— [`McpTransport`] 的
    /// 变体集合被限定在本仓真正落地的传输上（红线 14：声明即实现）。将来补 stdio bridge 时
    /// 若忘了在同一个 diff 里开闸（`is_implemented`），这里会继续把「配了但发不进去」当成
    /// 没 MCP 面 —— 失败方向是「不声明能力」，而不是「声明了却用不了」。
    #[must_use]
    pub fn has_mcp(&self) -> bool {
        self.mcp_injection != McpInjection::None
            && matches!(self.transport, Some(transport) if transport.is_implemented())
    }

    // 「怎么给它**发**消息」**不在这里**：它不是 per-CLI 事实。CLI 成员的进程就在 PTY 里，
    // 通道一律 `WorkerChannel::CLI_MEMBER`（见该常量的文档）；按「有 MCP 面 ⇒ Mcp」推导
    // 会得到一条不存在的通道（MCP over HTTP 没有 server→client 推送）。
    // 这里保留的 `result_channel` 才是 per-CLI 的：它由「有没有 hook」决定。

    /// 它怎么**报**结果（design §4.4 的 `result_channel`）。
    ///
    /// 只由 **hooks** 决定：有 hook 走 MCP 工具调用（`task_update`）；没有 hook
    /// 就只能读它打到 stdout 的 sentinel 行。
    #[must_use]
    pub fn result_channel(&self) -> ResultChannel {
        if self.hooks && self.has_mcp() {
            ResultChannel::Mcp
        } else {
            ResultChannel::Sentinel
        }
    }

    /// 执行层**今天能不能真的把它起起来**：`None` = 能，`Some(理由)` = 不能。
    ///
    /// # 为什么要有这一条
    ///
    /// 五条拒绝（无 MCP 面 / 模板缺失 / 注入档会写用户全局配置 / 写配置文件的档未实现 /
    /// 数据自相矛盾）都属于「起得来但用不了」。放在**建成员之前**判，队长拿到的是一条
    /// 可读理由；放到执行层再判，成员已经落库 —— 花名册里多出一个永远不动的名字，而队长
    /// 以为它已开工（`implement.md` C5）。
    ///
    /// # 今天能起的两档
    ///
    /// [`McpInjection::Argv`]（本次启动的参数，零落盘）与 [`McpInjection::ConfigDir`]
    /// （写进 Neeko 自己的隔离目录，用户配置零写入）。其余两档拒绝的理由不是「不会写」
    /// 而是「不该写」：它们改的是**用户手改的那份配置**，需要备份 / 幂等 / 拆除三件套。
    ///
    /// # 判据的单一来源
    ///
    /// `mcp::dispatch::spawn`（早拒）与 `execution::plan_member_spawn`（执行前再确认）
    /// 都问这里。两处各写一遍的后果不是重复，而是**漂移**：早拒放行了、执行层才拒绝，
    /// 表现就是上面那种「落库但永不启动」。
    #[must_use]
    pub fn launch_refusal(&self) -> Option<String> {
        if !self.has_mcp() {
            return Some(no_surface_message(self.agent_id));
        }
        match self.mcp_injection {
            // 启动参数注入：本次启动就生效、零落盘（`{{token_env}}` 那一族的凭证走
            // `credentials_env`，见 `execution::SpawnPlan`）。
            McpInjection::Argv if !self.mcp_argv.is_empty() => None,
            McpInjection::Argv => Some(format!(
                "agent `{}` is marked as launch-argument injection but carries no `mcp_argv` \
                 template in the admission table; refusing instead of starting a member whose \
                 tool surface would be silently missing",
                self.agent_id
            )),
            // 隔离配置目录：写的是 Neeko 自己的目录，用户配置零写入。
            McpInjection::ConfigDir => match self.config_dir {
                Some(spec) if !spec.add_argv.is_empty() => None,
                // 声明了档却没给命令 = 数据自相矛盾。失败方向必须是「不声明能力」。
                _ => Some(format!(
                    "agent `{}` is marked as config-directory injection but the admission table \
                     carries no `mcp add` command for it, so the isolated directory would stay \
                     empty and the member would start without a tool surface",
                    self.agent_id
                )),
            },
            // 写**用户全局**配置：v1 不做 —— 它需要备份 / 幂等 / 拆除三件套，
            // 而现在一件都没有（implement.md C3）。
            McpInjection::Subcommand => Some(format!(
                "agent `{}` injects MCP via {:?}, which writes the user's own global config file \
                 (`<cli> mcp add`); v1 refuses that because it mutates configuration the user edits \
                 by hand. Only launch-argument injection ({:?}) and isolated config-directory \
                 injection ({:?}) are implemented",
                self.agent_id,
                McpInjection::Subcommand,
                McpInjection::Argv,
                McpInjection::ConfigDir
            )),
            // 直接改配置文件：同样需要备份 / 幂等 / 拆除，且各家格式不一。
            McpInjection::ConfigFile => Some(format!(
                "agent `{}` injects MCP via {:?}, which the executor does not implement yet: \
                 writing a CLI's config file needs backup / idempotency / teardown, and v1 has \
                 none of them",
                self.agent_id, self.mcp_injection
            )),
            // `has_mcp()` 已在上面把 `None` 拦下；保留这条是为了让 match 穷尽且不撒谎。
            McpInjection::None => Some(no_surface_message(self.agent_id)),
        }
    }

    /// `approval_policy = Bypass` 时要追加的启动参数（其余策略一律空）。
    ///
    /// # 为何归 admission 而不是 dispatch / 执行层
    ///
    /// 三件输入全部是数据：本行的 `bypass_args`（per-CLI，红线 15）+ 策略是否 `Bypass`。
    /// 把这条规则放在数据旁边，执行层（2.5b 的启动参数装配）只需
    /// `admission_for(member.agent_id).bypass_args(member.approval_policy)` —— 输入
    /// 全是已落库的成员行字段，不需要任何额外的传递通道。
    ///
    /// 空列表 = 该 CLI 没有已实测的旁路开关（`reasonix`）。这里**不**自造一个猜测的开关：
    /// 「看起来旁路了」比「没旁路」危险得多（队长会以为不再需要守着审批）—— 该行的
    /// `unverified` 已把「能力未核实」随工具返回交给队长。
    #[must_use]
    pub fn bypass_args(&self, policy: ApprovalPolicy) -> Vec<String> {
        if policy != ApprovalPolicy::Bypass {
            return Vec::new();
        }
        self.bypass_args
            .iter()
            .map(|arg| (*arg).to_owned())
            .collect()
    }

    /// 它能不能**当队长**：`None` = 能，`Some(理由)` = 不能。
    ///
    /// # 为什么不是第二个独立判据
    ///
    /// 队长的前置条件比成员多**一条**：它必须在启动时就知道自己是队长（`prompt_argv` 非空）。
    /// 所以这里 **先问 [`Self::launch_refusal`]**（同一个函数，不是同一段逻辑的副本），
    /// 再补那一条。两份判据各写一遍的后果不是重复，而是漂移：面板 / `team_spawn` 说能起，
    /// `start_team_session` 却拒，两条路径的回答从此不一致。
    ///
    /// # 为什么空 `prompt_argv` 必须是拒绝
    ///
    /// 队长的第一个动作（`team_status` / `task_create`）**没有人能替它触发**：它起来后
    /// 不会收到任何刺激，于是永远停在一个空白会话里。而成员可以靠 `team_send` 的第一条
    /// 消息开始工作 —— 这就是两个角色不对称的全部理由。
    #[must_use]
    pub fn lead_refusal(&self) -> Option<String> {
        if let Some(why) = self.launch_refusal() {
            return Some(why);
        }
        if self.prompt_argv.is_empty() {
            return Some(format!(
                "agent `{}` carries no `prompt_argv` template in the admission table, so it cannot \
                 receive the role preamble; leading a team that way would start a session that \
                 never learns it is a lead (it would sit there doing nothing, which looks exactly \
                 like a working team)",
                self.agent_id
            ));
        }
        None
    }
}

/// 「没有 MCP 面」的**唯一**文案（`has_mcp()` 与 `launch_refusal()` 两条路径共用）。
///
/// 两处各写一句的后果不是重复：面板（`team_launchable_agents`）看到的理由会与
/// `team_spawn` 拒绝的理由长得不一样，用户会以为遇到两个不同的故障。
fn no_surface_message(agent_id: &str) -> String {
    format!(
        "agent `{agent_id}` has no MCP surface, so a spawned member could never receive a task \
         (channel = none); refusing to create a member that can only sit in the roster"
    )
}

/// MCP 传输形态（矩阵第 ③ 列）。
///
/// # 变体集合 = **本仓已实现的传输集合**（红线 14）
///
/// 这里的每一行都意味着「Neeko 有办法把 MCP 流量送进去」。所以 stdio 不在列：
/// `neeko-team-mcp.mjs` 的 bridge 尚未落地，加一个 `Stdio` 变体只会让
/// `AgentAdmission::has_mcp()` 把一条其实用不起来的配置宣传成「有工具面」。
/// 补 bridge 时同 diff 补变体，并在这里删掉这段说明。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpTransport {
    /// streamable HTTP（Neeko 的 axum 服务端直接当 endpoint）。
    Http,
}

impl McpTransport {
    /// 该传输的**实现**是否已在仓里（今天只有 [`McpTransport::Http`]）。
    ///
    /// 存在理由：将来引入 stdio 时，`has_mcp()` 不必改，只需要在 bridge 落地的同一个
    /// diff 里让这里返回 `true` —— 判据只有一个落点。
    #[must_use]
    pub const fn is_implemented(self) -> bool {
        matches!(self, McpTransport::Http)
    }
}
