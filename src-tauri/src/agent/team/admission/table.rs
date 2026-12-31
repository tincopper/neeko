//! 准入事实表与查表原语：`ADMISSIONS` / `NOT_SPAWNABLE` / `admission_for` / `refusal`。

use super::types::{
    AgentAdmission, ConfigDirSpec, McpTransport, MCP_CONFIG_PLACEHOLDER, MCP_URL_PLACEHOLDER,
    PREAMBLE_PLACEHOLDER, PREAMBLE_UNVERIFIED,
};
use crate::agent::team::delivery::PtySubmit;
use crate::agent::team::types::{AdmissionTier, McpInjection};

/// 准入事实表 —— **恰好 10 行**，与 `research/admission-matrix.md` 逐行一致。
///
/// 排序只按 id 字典序（让 diff 可读）；**没有任何逻辑依赖顺序**。
/// `dsh` 与 `mockAgent` 不在表内：前者 hook-only 且无 `AgentConfig`、后者是进程内
/// mock，二者都起不了 CLI 进程 —— 见 [`NOT_SPAWNABLE`]。
///
/// 每行的 `unverified` 就是矩阵里 B 级证据（配置已装、未跑一轮）与未实测项的原话，
/// **不要美化或删减**：它是队长判断「这条能力我能信多少」的唯一来源。
pub static ADMISSIONS: &[AgentAdmission] = &[
    // ① `claude --help`：`--mcp-config <file|string>` + `-H header`（实际有 stdio，只列 HTTP）；
    //    ② `~/.claude/settings.json` 有 `Stop` hook（B 级：已装未跑）；
    //    ③ preamble：`--append-system-prompt <prompt>`（实测见该行 unverified 那条的来源）。
    AgentAdmission {
        agent_id: "claude-code",
        hooks: true,
        mcp_injection: McpInjection::Argv,
        transport: Some(McpTransport::Http),
        bypass_args: &["--dangerously-skip-permissions"],
        // 本行原来是唯一一条 `unverified: &[]`（能力全实测）—— 现在多一条：preamble 这条路
        // 只验到参数解析（见 `PREAMBLE_UNVERIFIED`）。
        unverified: &[PREAMBLE_UNVERIFIED],
        mcp_argv: &["--mcp-config", MCP_CONFIG_PLACEHOLDER],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        prompt_argv: &["--append-system-prompt", PREAMBLE_PLACEHOLDER],
    },
    // ① `--mcp-config <fileOrString>`；② `Stop` / `PermissionRequest` / `StopFailure` 已装。
    //    传输「由 `--mcp-config` 的 JSON 决定」⇒ 未实测确认，见 unverified。
    AgentAdmission {
        agent_id: "codebuddy",
        hooks: true,
        mcp_injection: McpInjection::Argv,
        transport: Some(McpTransport::Http),
        bypass_args: &["-y", "--dangerously-skip-permissions"],
        unverified: &[
            "MCP transport is decided by the `--mcp-config` payload and was never probed on this machine",
            PREAMBLE_UNVERIFIED,
        ],
        mcp_argv: &["--mcp-config", MCP_CONFIG_PLACEHOLDER],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        prompt_argv: &["--append-system-prompt", PREAMBLE_PLACEHOLDER],
    },
    // ① `codex mcp add` → `config.toml [mcp_servers]`，但 `-c key=value` 可在**本次启动**
    //    覆盖而不碰文件（实测：`codex -c mcp_servers.neeko.url=… -c … mcp list` 看得到，
    //    `config.toml` 未被修改）；② `Stop` + `notify agent-turn-complete` 已装；
    //    传输 streamable HTTP；③ 鉴权用 `bearer_token_env_var`（`mcp list` 里显示
    //    `Bearer token`），而 `codex mcp add` **没有** header 选项。
    AgentAdmission {
        agent_id: "codex",
        hooks: true,
        mcp_injection: McpInjection::Argv,
        transport: Some(McpTransport::Http),
        bypass_args: &["--dangerously-bypass-approvals-and-sandbox"],
        unverified: &[
            "codex's header form (`http_headers`) parses but was never proven to be sent, so only the \
             verified `bearer_token_env_var` route is wired",
            "the complete approval-bypass switch set was not re-verified (only `--approve-for-me` was observed)",
            PREAMBLE_UNVERIFIED,
        ],
        mcp_argv: &[
            "-c",
            "mcp_servers.neeko-team.url=\"{{url}}\"",
            "-c",
            "mcp_servers.neeko-team.bearer_token_env_var=\"{{token_env}}\"",
        ],
        config_dir: None,
        // 裸正文 + `\r` 会被 codex 的 paste-burst 吞成「粘贴里的换行」（见 `PtySubmit` 的文档）。
        pty_submit: PtySubmit::BracketedPaste,
        // codex 的系统提示只能从**位置参数** `[PROMPT]` 进去（它没有 `--append-system-prompt`）：
        // 实测 `codex --model definitely-not-a-model <probe>` 会走过 argv 解析而停在 TUI 启动，
        // 而两个位置参数会直接报 `unexpected argument`。
        prompt_argv: &[PREAMBLE_PLACEHOLDER],
    },
    // 未安装、无任何实测 ⇒ 只能按「有配置文件注入面」推断。C 档。
    AgentAdmission {
        agent_id: "gemini",
        hooks: false,
        mcp_injection: McpInjection::ConfigFile,
        transport: Some(McpTransport::Http),
        bypass_args: &["--skip-trust", "--approval-mode", "yolo"],
        unverified: &[
            "not installed on this machine and never probed: hooks, transport and bypass args are all inferred",
        ],
        mcp_argv: &[],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        // 未安装 ⇒ 无法实测任何 argv 形态 ⇒ 空模板（**不能当队长**，也不会被误当成能当）。
        prompt_argv: &[],
    },
    // ① `grok mcp add --transport http|stdio|sse` + `-H`；② Neeko 无 grok hook 目标。C 档。
    AgentAdmission {
        agent_id: "grok",
        hooks: false,
        mcp_injection: McpInjection::Subcommand,
        transport: Some(McpTransport::Http),
        bypass_args: &["--always-approve"],
        unverified: &[
            "Neeko has no grok hook target, so completion signals are invisible (tier C) even though the MCP surface works",
        ],
        mcp_argv: &[],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        // 未实测：这一档连成员都做不了（`Subcommand` 写用户全局配置，v1 拒绝），preamble 无从验。
        // 空模板 = 不能当队长 —— 与本行「连成员也做不了」同一个方向。
        prompt_argv: &[],
    },
    // ① 无 `mcp` 子命令、`config.yml` 无 mcp 键 ⇒ 无 MCP 表面；② `agent_end` 已装。B 档。
    AgentAdmission {
        agent_id: "omp",
        hooks: true,
        mcp_injection: McpInjection::None,
        transport: None,
        bypass_args: &["--auto-approve"],
        unverified: &[
            "no MCP surface at all: results can only be recovered from the sentinel channel (tier B)",
        ],
        mcp_argv: &[],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        // 未实测：本行连工具面都没有（成员都做不了），没有理由去验一个用不上的启动参数。
        prompt_argv: &[],
    },
    // ① `opencode mcp add --url` + `--header`；② 插件 v2 模板存在但 `plugin: []` ⇒ **未安装**。
    AgentAdmission {
        agent_id: "opencode",
        hooks: true,
        mcp_injection: McpInjection::Subcommand,
        transport: Some(McpTransport::Http),
        bypass_args: &["--auto"],
        unverified: &[
            "the Neeko plugin is not installed in this user's opencode config, so turn hooks will not fire yet",
            "`opencode mcp add` writes the user's own config (`--global` or the project's), which v1 refuses",
            PREAMBLE_UNVERIFIED,
        ],
        mcp_argv: &[],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        // `--prompt <string>`（实测 `opencode --prompt <probe>` 把那段文字摆在 TUI 的输入框里），
        // 但本行今天不能当成员（`Subcommand` 档 v1 拒绝）—— 数据留着，等到它解除拒绝时
        // 不必重新实测。
        prompt_argv: &["--prompt", PREAMBLE_PLACEHOLDER],
    },
    // ① `pi mcp add --url <u> --header KEY=VALUE` → 写 `mcp.json`，且 `PI_CODING_AGENT_DIR`
    //    能把整个配置目录重定向到隔离目录（实测：隔离目录里出现 `mcp.json`、用户全局
    //    `mcp.json` 未被创建、symlink 的 `auth.json` 让 `pi -p` 仍能登录）；
    //    ② `agent_end` extension 已装。
    //
    // 三个实测出来的坑写在这行数据里（不是机制里）：
    // ① header 语法是 `KEY=VALUE`（`KEY: VALUE` 直接报错）；
    // ② symlink 必须在**首次运行之前**建好（pi 会自己创建空 `auth.json` 占位）；
    // ③ 镜像分两类（实测代价驱动的取舍）：
    //    · **用户资产**（`auth.json` / `models.json` / `settings.json` / `trust.json` /
    //      `extensions` / `skills` / `themes`）—— 必须镜像，否则成员是「未登录、无扩展」的裸进程；
    //    · **运行时缓存**（`npm` / `bin` / `models-store.json`）—— 也镜像：不镜像时 pi 会在隔离
    //      目录里现场跑一次 `npm install`（实测 ~10s **且需要网络**，离线时直接起不来）。
    //      代价是成员的写入会透传回用户缓存目录 —— 那正是用户自己跑 pi 时发生的事，且它是缓存
    //      （损坏即重建），不是用户编写的配置。
    //    · **绝不镜像**：`sessions/`（团队成员会话与用户历史分开）、`mcp.json`（我们自己写的）、
    //      `mcp-auth.json`（每成员 OAuth 态）。
    AgentAdmission {
        agent_id: "pi",
        hooks: true,
        mcp_injection: McpInjection::ConfigDir,
        transport: Some(McpTransport::Http),
        bypass_args: &["--approve"],
        unverified: &[
            "`--approve` semantics were never verified: it trusts the project files, it may not waive every prompt",
            PREAMBLE_UNVERIFIED,
        ],
        mcp_argv: &[],
        config_dir: Some(ConfigDirSpec {
            env: "PI_CODING_AGENT_DIR",
            mcp_file: "mcp.json",
            add_argv: &[
                "mcp",
                "add",
                "neeko-team",
                "--url",
                MCP_URL_PLACEHOLDER,
                "--header",
                "x-neeko-team-token={{token}}",
            ],
            home_subdir: ".pi/agent",
            mirror: &[
                "auth.json",
                "models.json",
                "settings.json",
                "trust.json",
                "extensions",
                "skills",
                "themes",
                // 运行时缓存：不镜像 = 每成员第一次启动付一次 `npm install` + 网络
                "npm",
                "bin",
                "models-store.json",
            ],
        }),
        pty_submit: PtySubmit::Plain,
        // 实测：`pi --append-system-prompt <probe> --model definitely-not-a-model -p …` 停在
        // `Model "…" not found`（即 argv 已被完整解析），而未知开关会得到 `Unknown option`。
        prompt_argv: &["--append-system-prompt", PREAMBLE_PLACEHOLDER],
    },
    // ① `--mcp-config` + `--strict-mcp-config` + `--allowed-mcp-server-names`；
    //    ② `Stop` / `PermissionRequest` / `StopFailure` 已装。传输同 codebuddy，未实测。
    AgentAdmission {
        agent_id: "qoder",
        hooks: true,
        mcp_injection: McpInjection::Argv,
        transport: Some(McpTransport::Http),
        bypass_args: &["--dangerously-skip-permissions"],
        unverified: &[
            "MCP transport is decided by the `--mcp-config` payload and was never probed on this machine",
            PREAMBLE_UNVERIFIED,
        ],
        mcp_argv: &["--mcp-config", MCP_CONFIG_PLACEHOLDER, "--strict-mcp-config"],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        prompt_argv: &["--append-system-prompt", PREAMBLE_PLACEHOLDER],
    },
    // ① 无 mcp 子命令实测；② Neeko 无 reasonix hook 目标 ⇒ 三档里最小的一种。C 档。
    AgentAdmission {
        agent_id: "reasonix",
        hooks: false,
        mcp_injection: McpInjection::ConfigFile,
        transport: None,
        bypass_args: &[],
        unverified: &[
            "Neeko has no reasonix hook target and no MCP transport was verified, so nothing can be injected or reported",
        ],
        mcp_argv: &[],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        // 未实测（本行连成员都做不了）：空模板 = 不能当队长，失败方向与其余各列一致。
        prompt_argv: &[],
    },
];

/// 已知但**不可**作为团队的进程成员（[`refusal`] 会点名它们，防止队长反复重试）。
struct NotSpawnable {
    /// `AgentConfig.id`（或不可 spawn 的已知 id）。
    agent_id: &'static str,
    /// 可读理由（会原样进 `NotFound` 的错误信息）。
    reason: &'static str,
}

/// 「这些 id 真的存在，但起不了进程」的两条事实。
static NOT_SPAWNABLE: &[NotSpawnable] = &[
    NotSpawnable {
        agent_id: "dsh",
        // hook-only：它自己往 `/hook/dsh` 上报回合，本仓没有它的 `AgentConfig`。
        //
        // 文案是**英文**：这条字符串经 `NotFound` 进 `tools/call` 的 `content`，是写给
        // 队长模型读的纠正提示。同一句里混两种语言会降低它照抄/自纠的准确率。
        reason: "hook-only CLI that reports its own turns but has no `AgentConfig` in this repo, \
                 so `team_spawn` cannot launch a process for it",
    },
    NotSpawnable {
        agent_id: "mockAgent",
        // 进程内 mock（`ChatLaunch { inprocess: true }`）—— 没有 CLI 进程可注入。
        reason:
            "in-process mock agent (chat only, `ChatLaunch { inprocess: true }`), not a CLI process",
    },
];

/// 把「查表」与「比较」隔开，理由见 `per_cli_facts_live_only_in_the_table`。
///
/// 这是一条**查表原语**，不是按 CLI 名分支：它对表里每一行一视同仁，调用方拿到的
/// 是行本身而不是「命中某个特例后执行的专用逻辑」。
fn same_id(left: &str, right: &str) -> bool {
    left == right
}

/// 按 `AgentConfig.id` 查准入事实；不可作成员（含未知 id）一律 `None`。
#[must_use]
pub fn admission_for(agent_id: &str) -> Option<&'static AgentAdmission> {
    ADMISSIONS
        .iter()
        .find(|row| same_id(row.agent_id, agent_id))
}

/// 成员那台 CLI 的**提交形态**（投递协议的第一个事实）。
///
/// 内部复用 [`admission_for`]：查表与 id 归一化（`same_id`）只有那一处，另写一遍查表
/// 就会让「哪些 id 算同一台 CLI」有两个答案（而 `per_cli_facts_live_only_in_the_table`
/// 会把它当成第二条事实源）。未登记的 id → [`PtySubmit::Plain`]：未登记的不可能是成员，
/// 而 `Plain` 与改动前逐字节相同 —— 失败方向是「不变」。
#[must_use]
pub fn pty_submit_for(agent_id: &str) -> PtySubmit {
    admission_for(agent_id).map_or(PtySubmit::Plain, |row| row.pty_submit)
}

/// 由 `(hooks, mcp)` 推导准入档位。**纯函数**（design §4.4 的三档）。
///
/// - `hooks == false` ⇒ C：完成信号只能靠 sentinel 打印，**卡住永远不可知**；
/// - `hooks == true` 且有 MCP 面 ⇒ A；
/// - `hooks == true` 但无 MCP 面 ⇒ B（结果多一跳，可信度不降）。
#[must_use]
pub fn tier_of(admission: &AgentAdmission) -> AdmissionTier {
    match (admission.hooks, admission.has_mcp()) {
        (false, _) => AdmissionTier::C,
        (true, true) => AdmissionTier::A,
        (true, false) => AdmissionTier::B,
    }
}

/// 不可作为成员时给出**可读**理由（列出已知 agent id）。
///
/// 写给**队长模型**看的：它拿到这条错误要能自己纠正（换一个 id 重试），
/// 所以必须同时给出「能用的 id 有哪些」与「某些 id 为什么不能用」。
#[must_use]
pub fn refusal(agent_id: &str) -> String {
    let spawnable = ADMISSIONS
        .iter()
        .map(|row| row.agent_id)
        .collect::<Vec<_>>()
        .join(", ");
    let blocked = NOT_SPAWNABLE
        .iter()
        .map(|row| format!("{} ({})", row.agent_id, row.reason))
        .collect::<Vec<_>>()
        .join("; ");
    let head = match NOT_SPAWNABLE
        .iter()
        .find(|row| same_id(row.agent_id, agent_id))
    {
        // 已知但起不了进程：直接说清是哪一条事实拦住了它。
        Some(row) => format!(
            "`{agent_id}` is a known agent but cannot be a team member: {}",
            row.reason
        ),
        // 完全不认识：错误信息的价值全在后面的两张清单上。
        None => format!("`{agent_id}` is not a known agent id"),
    };
    format!("{head}; spawnable agent ids: {spawnable}; known but not spawnable: {blocked}")
}
