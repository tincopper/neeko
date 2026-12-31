//! Admission unit tests (moved verbatim from the former inline `#[cfg(test)] mod tests`).

use super::*;
use crate::agent::team::delivery::PtySubmit;
use crate::agent::team::identity::TEAM_TOKEN_ENV;
use crate::agent::team::types::{AdmissionTier, McpInjection, MemberRole, ResultChannel};
use crate::common::error::AppError;

/// 矩阵 10 行 → `tier_of` 结果（P0 实测产物，**逐行一条断言**）。
///
/// 保护的不变量：档位**由数据推导**而不是被声明。任何一行漂移（例如给 `omp`
/// 补上一个并不存在的 MCP 传输）都会让它从 B 变成 A，而 A 意味着「结果走 MCP
/// 工具调用」—— 那是一条它根本发不出来的路径（红线 14）。
#[test]
fn tier_matches_the_admission_matrix_row_by_row() {
    let expected: [(&str, AdmissionTier); 10] = [
        ("claude-code", AdmissionTier::A),
        ("codebuddy", AdmissionTier::A),
        ("codex", AdmissionTier::A),
        ("gemini", AdmissionTier::C),
        ("grok", AdmissionTier::C),
        ("omp", AdmissionTier::B),
        ("opencode", AdmissionTier::A),
        ("pi", AdmissionTier::A),
        ("qoder", AdmissionTier::A),
        ("reasonix", AdmissionTier::C),
    ];
    assert_eq!(ADMISSIONS.len(), expected.len(), "准入表行数与矩阵不符");
    for (agent_id, tier) in expected {
        let admission =
            admission_for(agent_id).unwrap_or_else(|| panic!("{agent_id} 必须在准入表里"));
        assert_eq!(tier_of(admission), tier, "{agent_id} 的档位与矩阵不符");
    }
}

/// 矩阵一行的四列：`hooks` / 注入方式 / 传输 / 旁路参数。
type MatrixRow = (
    &'static str,
    bool,
    McpInjection,
    Option<McpTransport>,
    &'static [&'static str],
);

/// 矩阵的其余四列（hooks / injection / transport / bypass_args）逐行对齐。
///
/// 保护的不变量：`tier_of` 只吃 `hooks` + MCP 两列，所以档位测试**证明不了**
/// 注入方式、传输与旁路参数是对的 —— 而这三列恰好是 `team_spawn` 真正要往下传
/// 的东西（注入方式决定 2.5b 怎么配 MCP，旁路参数决定 Bypass 能不能生效）。
#[test]
fn admission_rows_match_the_p0_matrix_column_by_column() {
    let expected: [MatrixRow; 10] = [
        (
            "claude-code",
            true,
            McpInjection::Argv,
            Some(McpTransport::Http),
            &["--dangerously-skip-permissions"],
        ),
        (
            "codebuddy",
            true,
            McpInjection::Argv,
            Some(McpTransport::Http),
            &["-y", "--dangerously-skip-permissions"],
        ),
        (
            "codex",
            true,
            McpInjection::Argv,
            Some(McpTransport::Http),
            &["--dangerously-bypass-approvals-and-sandbox"],
        ),
        (
            "gemini",
            false,
            McpInjection::ConfigFile,
            Some(McpTransport::Http),
            &["--skip-trust", "--approval-mode", "yolo"],
        ),
        (
            "grok",
            false,
            McpInjection::Subcommand,
            Some(McpTransport::Http),
            &["--always-approve"],
        ),
        ("omp", true, McpInjection::None, None, &["--auto-approve"]),
        (
            "opencode",
            true,
            McpInjection::Subcommand,
            Some(McpTransport::Http),
            &["--auto"],
        ),
        (
            "pi",
            true,
            McpInjection::ConfigDir,
            Some(McpTransport::Http),
            &["--approve"],
        ),
        (
            "qoder",
            true,
            McpInjection::Argv,
            Some(McpTransport::Http),
            &["--dangerously-skip-permissions"],
        ),
        ("reasonix", false, McpInjection::ConfigFile, None, &[]),
    ];

    assert_eq!(ADMISSIONS.len(), expected.len());
    for (agent_id, hooks, injection, transport, bypass_args) in expected {
        let admission =
            admission_for(agent_id).unwrap_or_else(|| panic!("{agent_id} 必须在准入表里"));
        assert_eq!(admission.hooks, hooks, "{agent_id} 的 hooks 列不符");
        assert_eq!(
            admission.mcp_injection, injection,
            "{agent_id} 的 MCP 注入方式不符"
        );
        assert_eq!(admission.transport, transport, "{agent_id} 的传输不符");
        assert_eq!(
            admission.bypass_args, bypass_args,
            "{agent_id} 的审批旁路参数不符"
        );
    }
}

/// 表长 10 且 id 唯一。
///
/// 保护的不变量：`ADMISSIONS` 是 `team_spawn` 的唯一准入源。多一行 = 向模型
/// 声明一个没实测过的能力；少一行 = 那个 CLI 永远起不来成员（且错误信息还会
/// 说着「不是已知 agent id」）。
///
/// **不再写第三份 id 字面量清单**：集合完整性由上两个表驱动用例负责（它们遍历
/// 矩阵的 10 个 id 并逐个 `admission_for`，多/少/重复都会在那一侧红），这里只钉
/// 「行数 + 唯一性」这两条与具体 id **无关**的性质。同一份事实在三个地方各写一遍，
/// 改矩阵时就要改三处。
#[test]
fn table_has_ten_unique_ids() {
    assert_eq!(ADMISSIONS.len(), 10);
    let mut ids: Vec<&str> = ADMISSIONS.iter().map(|row| row.agent_id).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), 10, "准入表的 agent id 必须唯一");
}

/// 准入表与 `builtin_configs()` 必须指着同一批 agent —— 两个真相源之间的唯一桥。
///
/// # 为何这条不能用「读起来一样」代替
///
/// 准入表的 `agent_id` 是**查 AgentConfig 的 key**（`agent/builtin/providers.rs`），
/// 而 `dsh` 被拒的理由恰恰是「没有 `AgentConfig`」。但那道判据以前只对 `dsh`
/// 一个人做了人肉检查 —— 其余 10 行只需“看起来拼得对”就能进表。这条用例把它变成
/// 机器判据：准入表里任何一个 id 在 `builtin_configs()` 里找不到，`team_spawn` 就会
/// 接受一个**永远拉不起进程**的 agent（失败点在 2.5b 的接线段，离家很远）。
#[test]
fn every_admitted_agent_has_an_agent_config() {
    let configs = crate::agent::builtin::builtin_configs();
    for row in ADMISSIONS {
        let config = configs.iter().find(|config| config.id == row.agent_id);
        let config = config.unwrap_or_else(|| {
            panic!(
                "`{}` 在准入表里但没有 `AgentConfig` —— team_spawn 无法为它拉起进程",
                row.agent_id
            )
        });
        assert!(
            !config.command.trim().is_empty(),
            "`{}` 的 `AgentConfig.command` 是空的：没有可执行程序就起不了成员",
            row.agent_id
        );
    }
    // 反向：`dsh` 被拒的那条理由（无 `AgentConfig`）必须仍然成立。
    assert!(
        !configs.iter().any(|config| config.id == "dsh"),
        "dsh 若长出了 AgentConfig，`NOT_SPAWNABLE` 里那条理由就过期了"
    );
}

/// 模板必须与注入档**逐行一致**（执行层按档位决定用哪一列）。
///
/// 四条不变量（一条一档）：
/// - `Argv` 行必须有模板，且模板里含**至少一个**占位符 —— 否则执行层拿到一条不带 MCP
///   配置的启动命令，成员起来但 tool 面静默不可见（最难查的失败形态）；
/// - `ConfigDir` 行必须有 `config_dir` 事实且 `add_argv` 含占位符（同理，写出的配置
///   里没有端点/凭证 = 哑巴成员）；
/// - 两种“已实现”的档**不得同时**携带：有模板却不用 = 第二个真相源，改档时必然漏一处；
/// - 其余档两列都必须为空。
///
/// 这里只钉“档与数据同生共死”和几个**实测确定的**形状，不复制整张表：逐行内容由
/// `admission_rows_match_the_p0_matrix_column_by_column` 负责。
#[test]
fn injection_gear_and_its_data_column_live_and_die_together() {
    let has_placeholder = |template: &[&str]| template.iter().any(|arg| arg.contains("{{"));
    for row in ADMISSIONS {
        let is_argv = row.mcp_injection == McpInjection::Argv;
        let is_config_dir = row.mcp_injection == McpInjection::ConfigDir;
        assert_eq!(
            is_argv,
            !row.mcp_argv.is_empty(),
            "`{}`: 注入档 {:?} 与 argv 模板不一致",
            row.agent_id,
            row.mcp_injection
        );
        assert_eq!(
            is_config_dir,
            row.config_dir.is_some(),
            "`{}`: 注入档 {:?} 与 `config_dir` 事实列不一致",
            row.agent_id,
            row.mcp_injection
        );
        if is_argv {
            assert!(
                has_placeholder(row.mcp_argv),
                "`{}`: Argv 档的模板必须含占位符，否则拼不出 MCP 配置",
                row.agent_id
            );
        }
        if let Some(spec) = row.config_dir {
            assert!(
                has_placeholder(spec.add_argv),
                "`{}`: ConfigDir 档的 `add_argv` 必须含占位符，否则写出的配置没有端点/凭证",
                row.agent_id
            );
            assert!(
                !spec.env.is_empty(),
                "{}: 重定向 env 名不得为空",
                row.agent_id
            );
            assert!(
                !spec.mcp_file.is_empty(),
                "{}: 配置文件名不得为空",
                row.agent_id
            );
            assert!(
                !spec.mirror.is_empty(),
                "{}: 镜像条目不得为空",
                row.agent_id
            );
        }
    }

    // 三家 `--mcp-config` CLI 的具体形状（qoder 额外要 `--strict-mcp-config`）。
    for (agent_id, len) in [("claude-code", 2), ("codebuddy", 2), ("qoder", 3)] {
        let row = admission_for(agent_id).expect("admitted");
        assert_eq!(row.mcp_argv.len(), len, "{agent_id} 的启动参数个数");
        assert_eq!(row.mcp_argv[0], "--mcp-config", "{agent_id}");
    }
    assert_eq!(
        admission_for("qoder").expect("admitted").mcp_argv[2],
        "--strict-mcp-config"
    );
}

/// 渲染：**五种**占位符都能替，且可以嵌在更长的参数里。
///
/// 保护的不变量：pi 的 header 写法是 `x-neeko-team-token={{token}}`（实测）—— 只做
/// “整元素等于占位符”的替换会把 `{{token}}` 原样发给 CLI，于是成员带一个无效 header
/// 启动，而错误在 401 那一层才出现（离家很远）。
#[test]
fn render_substitutes_all_five_placeholders_even_inside_an_argument() {
    let ctx = RenderContext::new(
        "{}".to_owned(),
        "http://h/team/mcp",
        "tok",
        Some("You are a worker."),
    );
    let rendered = render_argv(
        &[
            "--json",
            MCP_CONFIG_PLACEHOLDER,
            MCP_URL_PLACEHOLDER,
            TOKEN_PLACEHOLDER,
            TOKEN_ENV_PLACEHOLDER,
            "x-neeko-team-token={{token}}",
            PREAMBLE_PLACEHOLDER,
            "plain",
        ],
        &ctx,
    )
    .expect("render");
    assert_eq!(
        rendered,
        vec![
            "--json".to_owned(),
            "{}".to_owned(),
            "http://h/team/mcp".to_owned(),
            "tok".to_owned(),
            TEAM_TOKEN_ENV.to_owned(),
            "x-neeko-team-token=tok".to_owned(),
            "You are a worker.".to_owned(),
            "plain".to_owned(),
        ]
    );
}

/// 五个占位符**常量**与渲染器认识的名字是同一份（改名即断链）。
///
/// 保护的不变量：`render_arg` 里那张 `value()` 表用的是裸名（`"url"`），而常量带
/// 花括号（`"{{url}}"`）—— 两处各自手写就会在改名时只改一处，于是模板里的占位符变成
/// “未知”，每个成员都在启动期被拒。这条用例把它们钉在一起。
#[test]
fn every_placeholder_constant_is_known_to_the_renderer() {
    let ctx = RenderContext::new("{cfg}".to_owned(), "u", "t", Some("role"));
    for (placeholder, expected) in [
        (MCP_CONFIG_PLACEHOLDER, "{cfg}"),
        (MCP_URL_PLACEHOLDER, "u"),
        (TOKEN_PLACEHOLDER, "t"),
        (TOKEN_ENV_PLACEHOLDER, TEAM_TOKEN_ENV),
        (PREAMBLE_PLACEHOLDER, "role"),
    ] {
        let rendered =
            render_argv(&[placeholder], &ctx).unwrap_or_else(|err| panic!("{placeholder}: {err}"));
        assert_eq!(rendered[0], expected, "{placeholder} 渲染出的值不对");
    }
}

/// `{{preamble}}` 是**已知**占位符：缺的是调用方没给角色上下文，不是模板写错。
///
/// 保护的不变量（本轮故障的同一个形态）：把空串当值发出去，CLI 会带着一条空的系统
/// 提示启动 —— 一个不知道自己是谁的队长与一个正常团队看起来毫无区别。
#[test]
fn a_missing_preamble_is_an_error_not_an_empty_argument() {
    let ctx = RenderContext::new("{}".to_owned(), "u", "t", None);
    let err = render_argv(&["--append-system-prompt", PREAMBLE_PLACEHOLDER], &ctx)
        .expect_err("没有角色上下文时必须报错");
    assert!(matches!(err, AppError::Unsupported(_)), "{err:?}");
    assert!(err.to_string().contains("preamble"), "{err}");
    assert!(!err.to_string().contains("no renderer knows"), "{err}");
}

/// 未知 / 未闭合的占位符 = **错误**，不是原样保留。
///
/// 保护的不变量：静默保留字面量的错误形态是“成员带着 `{{token}}` 启动”——
/// 既能跑、又永远 401，且磁盘上没有任何一处能看出原因。
#[test]
fn render_refuses_unknown_and_unclosed_placeholders() {
    let ctx = RenderContext::new("{}".to_owned(), "u", "t", Some("role"));
    for template in [vec!["{{uurl}}"], vec!["--url", "x={{url}"], vec!["{{}}"]] {
        let err = render_argv(&template, &ctx).expect_err("未知/未闭合的占位符必须报错");
        assert!(
            matches!(err, AppError::Unsupported(_)),
            "{template:?}: {err:?}"
        );
        assert!(
            err.to_string().contains("placeholder"),
            "{template:?}: {err}"
        );
    }
}

/// codex 的启动参数：**逐字**钉住实测形状（`-c key=value` 覆盖，不写任何文件）。
///
/// 三条判据串联，任一条单独都不够：
/// ① 形状是 `-c` + `mcp_servers.<server>.<key>="<value>"`（写错 codex 会静默忽略）；
/// ② 鉴权走 `bearer_token_env_var`，它的值必须**恰好**是 [`TEAM_TOKEN_ENV`]
///    （否则子进程 env 里的凭证对不上，成 401）；
/// ③ 模板确实需要凭证 env（`needs_credentials_env`）—— 这就是执行层注入只那一条 env 的判据。
#[test]
fn codex_argv_is_the_verified_config_override() {
    let row = admission_for("codex").expect("admitted");
    let ctx = RenderContext::new(
        "{}".to_owned(),
        "http://127.0.0.1:1/team/mcp",
        "tok",
        Some("role"),
    );
    let rendered = render_argv(row.mcp_argv, &ctx).expect("render");
    assert_eq!(
        rendered,
        vec![
            "-c".to_owned(),
            "mcp_servers.neeko-team.url=\"http://127.0.0.1:1/team/mcp\"".to_owned(),
            "-c".to_owned(),
            format!("mcp_servers.neeko-team.bearer_token_env_var=\"{TEAM_TOKEN_ENV}\""),
        ]
    );
    assert!(
        needs_credentials_env(row.mcp_argv),
        "codex 的 argv 只放 env 名字，值必须由 `credentials_env` 提供"
    );
    // 反例：`--mcp-config` 三家不需要凭证 env（凭证在 JSON 里）。
    for agent_id in ["claude-code", "codebuddy", "qoder"] {
        let row = admission_for(agent_id).expect("admitted");
        assert!(
            !needs_credentials_env(row.mcp_argv),
            "{agent_id}: 凭证已在 `--mcp-config` 的 JSON 里，不该再注入 env"
        );
    }
}

/// pi 的 `mcp add` 命令：**逐字**钉住实测形状，特别是 `--header` 的 `KEY=VALUE` 语法。
///
/// 保护的不变量（变异验证：把 `=` 改成 `: ` 本用例变红）：实测 `pi mcp add` 的 header
/// 参数只收 `KEY=VALUE`，写成 `KEY: VALUE` 直接报错。header 名还必须等于端点读的
/// [`crate::agent::team::mcp::protocol::TOKEN_HEADER`]（单源，否则成员带错 header 名登录）。
#[test]
fn pi_add_argv_is_the_verified_key_value_form() {
    let row = admission_for("pi").expect("admitted");
    let spec = row.config_dir.expect("pi 用 ConfigDir 档");
    let ctx = RenderContext::new(
        "{}".to_owned(),
        "http://127.0.0.1:1/team/mcp",
        "tok",
        Some("role"),
    );
    let rendered = render_argv(spec.add_argv, &ctx).expect("render");

    assert_eq!(rendered[0], "mcp");
    assert_eq!(rendered[1], "add");
    // server 名必须与下发 JSON 用的是同一个（两处字面量不可避免，用例把它们钉在一起）。
    assert_eq!(rendered[2], crate::agent::team::execution::TEAM_SERVER_NAME);
    assert_eq!(rendered[3], "--url");
    assert_eq!(rendered[4], "http://127.0.0.1:1/team/mcp");
    assert_eq!(rendered[5], "--header");
    // 实测的两条：语法是 `KEY=VALUE`；header 名与端点同源。
    let header = rendered[6].as_str();
    let (name, value) = header
        .split_once('=')
        .unwrap_or_else(|| panic!("header 必须是 KEY=VALUE 形式，实际 {header:?}"));
    assert_eq!(name, crate::agent::team::mcp::protocol::TOKEN_HEADER);
    assert_eq!(value, "tok");
    assert!(
        !header.contains(": "),
        "`pi mcp add --header` 不收 `KEY: VALUE`，实测直接报错：{header:?}"
    );
    // 凭证走 header，不需要凭证 env。
    assert!(!needs_credentials_env(spec.add_argv));
}

/// 启动可行性：**已实现的两档能起**，其余档拒绝且理由可读（含该 CLI 自己写全局配置这一句）。
///
/// 保护的不变量（红线 14）：`launch_refusal` 是 `team_spawn` 与 `plan_member_spawn`
/// 共用的唯一判据。它变宽 = 声明了做不到的能力（成员永远不动）；变窄 = 一个能跑
/// 的 CLI 被莫名拒绝。
#[test]
fn launch_refusal_admits_the_implemented_gears_only() {
    for agent_id in ["claude-code", "codebuddy", "qoder", "codex", "pi"] {
        let row = admission_for(agent_id).expect("admitted");
        assert_eq!(row.launch_refusal(), None, "{agent_id} 今天应该能起");
    }
    // `Subcommand`：拒绝理由必须说清“写的是用户全局配置”（而不是“执行层没实现”）。
    for agent_id in ["grok", "opencode"] {
        let why = admission_for(agent_id)
            .expect("admitted")
            .launch_refusal()
            .unwrap_or_else(|| panic!("{agent_id} 必须被拒绝"));
        assert!(why.contains("Subcommand"), "{agent_id}: {why}");
        assert!(why.contains("global config"), "{agent_id}: {why}");
    }
    // `ConfigFile`：拒绝理由必须说清缺的是备份/幂等/拆除三件套。
    // （`reasonix` 不在这条里：它连传输都没有，先被「没有 MCP 面」拦下 ——
    // 所以今天的 `ConfigFile` 反例只有一家，不写成单元素循环。）
    let why = admission_for("gemini")
        .expect("admitted")
        .launch_refusal()
        .expect("gemini 必须被拒绝");
    assert!(why.contains("ConfigFile"), "gemini: {why}");
    assert!(why.contains("backup"), "gemini: {why}");
    // 无 MCP 面：理由与 `no_surface_message` 同一句（面板与工具返回不得长得不一样）。
    let why = admission_for("omp")
        .expect("admitted")
        .launch_refusal()
        .expect("omp 必须被拒绝");
    assert!(why.contains("no MCP surface"), "{why}");
}

/// 队长判据 = `launch_refusal` + **一条**：能不能收到角色 preamble。
///
/// 三层断言，合起来才完整：
/// ① 今天能当成员的 5 家**都能当队长**（它们都验过 `prompt_argv`）；
/// ② 拒绝的 5 家，`lead_refusal` 与 `launch_refusal` 是**同一句**（复用而不是重写）；
/// ③ 合成一行（能当成员、无 `prompt_argv`）⇒ 成员放行、队长拒绝。
///
/// 第 ③ 条是本轮真正新增的判据：只测 ①② 的话，把 `lead_refusal` 写成
/// `launch_refusal` 的别名也能全绿（今天恰好没有这样的行）—— 那种漂移会在表里出现
/// 第一个「能起不能当队长」的 CLI 时静默放行一个不动的队长。
#[test]
fn lead_refusal_is_launch_refusal_plus_the_preamble_condition() {
    for row in ADMISSIONS {
        match row.launch_refusal() {
            Some(why) => assert_eq!(
                row.lead_refusal(),
                Some(why),
                "`{}`: 成员都当不了的 CLI，理由不得被改写成另一句",
                row.agent_id
            ),
            None => assert_eq!(
                row.lead_refusal(),
                None,
                "`{}` 今天能当成员且验过 prompt_argv，就该能当队长",
                row.agent_id
            ),
        }
    }

    // ③ 合成行：能当成员，但无法接收系统提示。
    let row = AgentAdmission {
        agent_id: "synthetic-no-prompt",
        hooks: true,
        mcp_injection: McpInjection::Argv,
        transport: Some(McpTransport::Http),
        bypass_args: &[],
        mcp_argv: &["--mcp-config", MCP_CONFIG_PLACEHOLDER],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        prompt_argv: &[],
        unverified: &[],
    };
    assert_eq!(row.launch_refusal(), None, "作为成员它应该能起");
    let why = row.lead_refusal().expect("作为队长必须被拒绝");
    assert!(why.contains("prompt_argv"), "{why}");
    assert!(
        why.contains("never learns it is a lead"),
        "理由必须说清「会起来一个不动的会话」：{why}"
    );
}

/// `prompt_argv` 这一列的内部一致性（红线 14 的数据侧）。
///
/// 三条判据：
/// - 非空 ⇒ **必须**含 `{{preamble}}`：没有占位符的模板就是把角色文本丢掉，而
///   「起来了但不知道自己是队长」正是本轮要修的故障；
/// - 非空 ⇒ 本行 `unverified` 必须带上「只验了参数解析」那句（诚实面随能力一起进表）；
/// - 空 ⇒ 只能是「本行连成员都当不了」（否则一个能跑的 CLI 被默默剥夺了队长资格）。
#[test]
fn the_prompt_argv_column_is_consistent_with_the_row() {
    for row in ADMISSIONS {
        if row.prompt_argv.is_empty() {
            assert!(
                row.launch_refusal().is_some(),
                "`{}`: 能起成员的 CLI 不得没有 prompt_argv（那样它永远当不了队长）",
                row.agent_id
            );
            continue;
        }
        assert!(
            row.prompt_argv
                .iter()
                .any(|arg| arg.contains(PREAMBLE_PLACEHOLDER)),
            "`{}`: prompt_argv 里没有 {PREAMBLE_PLACEHOLDER}，角色文本会被静默丢掉",
            row.agent_id
        );
        assert!(
            row.unverified.contains(&PREAMBLE_UNVERIFIED),
            "`{}`: 声明了 prompt_argv 就必须把「只验了参数解析」写进 unverified",
            row.agent_id
        );
    }
    // 反向：今天确实至少有五家能当队长（否则上面两个循环可以全空集通過）。
    let leads = ADMISSIONS
        .iter()
        .filter(|row| row.lead_refusal().is_none())
        .count();
    assert!(leads >= 5, "能当队长的 CLI 只剩 {leads} 家，与矩阵不符");
}

/// `prompt_argv` 里的 profile —— 只有三种已实测的形态，没有第四种。
///
/// 保护的不变量（红线 14）：这里每多一种「看起来能行」的写法，就多一个
/// 「参数被忽略、会话静默没有系统提示」的可能。本仓实测过的只有：
///
/// | 形态 | 谁 | 验法 |
/// | --- | --- | --- |
/// | `--append-system-prompt {{preamble}}` | claude-code / codebuddy / pi / qoder | 未知开关会报 `unknown option`，而这四家在 `--model <不存在>` 上报的是**模型**错误 |
/// | `{{preamble}}`（位置参数） | codex | 两个位置参数 → `unexpected argument` |
/// | `--prompt {{preamble}}` | opencode | 未知开关 → 打印 usage；`--prompt <probe>` → probe 出现在输入框 |
#[test]
fn the_prompt_argv_only_uses_the_three_verified_shapes() {
    for row in ADMISSIONS {
        match row.prompt_argv {
            // 未实测的 CLI：空模板（不是“许一个猜测的开关”）。
            [] => {}
            [flag, placeholder] if *flag == "--append-system-prompt" || *flag == "--prompt" => {
                assert_eq!(*placeholder, PREAMBLE_PLACEHOLDER, "`{}`", row.agent_id);
            }
            // codex：系统提示只能从位置参数 `[PROMPT]` 进去（它没有 `--append-system-prompt`）。
            [placeholder] => assert_eq!(*placeholder, PREAMBLE_PLACEHOLDER, "`{}`", row.agent_id),
            other => panic!(
                "`{}` 的 prompt_argv 是未实测的形状：{other:?}（只允许 ① --append-system-prompt ② --prompt ③ 位置参数）",
                row.agent_id
            ),
        }
    }
}

/// 面板数据面：**每个 id 都过同一个判据**，不在表里的也说清缺什么。
///
/// 保护的不变量（prd R0.4）：能力缺口必须在 UI 上可见。用一份“不在表里”的输入
/// （用户自定义 CLI / `dsh`）验证它不会静默变成“能启动”—— 那种失败形态正是用户
/// 点到一个必然报错的按钮。
#[test]
fn launchable_agents_maps_every_id_through_the_admission_table() {
    let ids: Vec<String> = vec![
        "pi".to_owned(),
        "claude-code".to_owned(),
        "grok".to_owned(),
        "dsh".to_owned(),
        "my-custom-cli".to_owned(),
        // 重复项必须去重（面板不该出现两行同名）。
        "pi".to_owned(),
    ];
    let rows = launchable_agents(&ids, MemberRole::Worker);
    let ids_out: Vec<&str> = rows.iter().map(|row| row.agent_id.as_str()).collect();
    assert_eq!(
        ids_out,
        vec!["claude-code", "dsh", "grok", "my-custom-cli", "pi"],
        "输出按 id 排序且去重"
    );

    for row in &rows {
        match row.agent_id.as_str() {
            "claude-code" | "pi" => assert_eq!(row.refusal, None, "{} 应该能起", row.agent_id),
            "grok" => {
                let why = row.refusal.as_deref().expect("grok 必须置灰");
                // 与 `launch_refusal` **同一句**（不是第二个判据）。
                assert_eq!(
                    why,
                    admission_for("grok").unwrap().launch_refusal().unwrap()
                );
            }
            // 不在准入表里：理由里必须点名这件事，而不是只说“不支持”。
            other => {
                let why = row.refusal.as_deref().expect("不在表里必须置灰");
                assert!(
                    why.contains("not in the team admission table"),
                    "{other}: {why}"
                );
            }
        }
    }
}

/// 空输入 → 空输出（命令层不需要为“没有任何 agent”写特例）。
#[test]
fn launchable_agents_of_an_empty_list_is_empty() {
    assert!(launchable_agents(&[], MemberRole::Worker).is_empty());
}

/// `McpInjection::None` ⇒ B 档（hook 在、MCP 面不在）。
///
/// 保护的不变量：B 档的判据是**缺 MCP**，不是缺 hook。合并二者会把 `omp`
/// 误判成 C（于是 UI 会对一个能上报 `agent_end` 的成员写「卡住不可知」）。
#[test]
fn missing_mcp_surface_means_tier_b() {
    let omp = AgentAdmission {
        agent_id: "offline-probe",
        hooks: true,
        mcp_injection: McpInjection::None,
        transport: None,
        bypass_args: &[],
        mcp_argv: &[],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        prompt_argv: &[],
        unverified: &[],
    };
    assert_eq!(tier_of(&omp), AdmissionTier::B);
    // 传输缺失与注入方式为 None 等价（两者任一缺失都意味着「发不进去」）。
    let half = AgentAdmission {
        transport: None,
        mcp_injection: McpInjection::Argv,
        ..omp
    };
    assert_eq!(
        tier_of(&half),
        AdmissionTier::B,
        "只有注入方式没有传输 = 发不进去"
    );
}

/// `hooks == false` ⇒ C 档（**即使 MCP 面完整**）。
///
/// 保护的不变量：C 档不是「什么都缺」，而是「完成信号这一项缺」——
/// `grok` 有完整 MCP 却仍是 C。判据写反会把 C 档的成员宣传成 A 档。
#[test]
fn missing_hooks_means_tier_c_even_with_mcp() {
    let grok = AgentAdmission {
        agent_id: "offline-probe",
        hooks: false,
        mcp_injection: McpInjection::Argv,
        transport: Some(McpTransport::Http),
        bypass_args: &[],
        mcp_argv: &[],
        config_dir: None,
        pty_submit: PtySubmit::Plain,
        prompt_argv: &[],
        unverified: &[],
    };
    assert_eq!(tier_of(&grok), AdmissionTier::C);
}

/// `result_channel` 由 **hooks** 决定；**工具面**（`has_mcp`）是另一列，两者不合并。
///
/// 保护的不变量：`grok` 是「有工具面但报不上来」的反例 —— 按档位一刀切
/// （C ⇒ 两列全 `None`/`Sentinel`）会白白丢掉它可用的 MCP 面。而「能收」这件事
/// 由 `has_mcp` 表达，**不是** `channel`：CLI 成员的入站通道一律 PTY
/// （`WorkerChannel::CLI_MEMBER` —— MCP over HTTP 没有 server→client 推送）。
#[test]
fn result_channel_comes_from_hooks_while_the_tool_surface_is_its_own_column() {
    let cases: [(&str, bool, ResultChannel); 4] = [
        // A 档：hook + 工具面都在 ⇒ 结果走工具调用。
        ("claude-code", true, ResultChannel::Mcp),
        // B 档：无工具面（收不到任务，`team_spawn` 早拒），结果也只能靠 sentinel。
        ("omp", false, ResultChannel::Sentinel),
        // C 档但有工具面：能用工具，但报不上来 ⇒ sentinel。
        ("grok", true, ResultChannel::Sentinel),
        // C 档且只写配置文件、无传输：工具面不成立。
        ("reasonix", false, ResultChannel::Sentinel),
    ];
    for (agent_id, has_mcp, result_channel) in cases {
        let admission = admission_for(agent_id).expect("admitted");
        assert_eq!(admission.has_mcp(), has_mcp, "{agent_id} 的 MCP 工具面");
        assert_eq!(
            admission.result_channel(),
            result_channel,
            "{agent_id} 的 result_channel"
        );
    }
}

/// `dsh` 不进表（hook-only、无 `AgentConfig`），且拒绝理由点名这一条。
///
/// 保护的不变量：`dsh` 是「看起来属于本仓」的陷阱 —— 它的 hook 能上报，
/// 所以很容易被顺手加进准入表；但它没有 `AgentConfig`，`team_spawn` 无法
/// 为它拉起进程（失败会在 2.5b 的接线段炸出一个半生不死的成员）。
#[test]
fn dsh_is_not_admitted_and_the_refusal_names_the_missing_agent_config() {
    assert!(admission_for("dsh").is_none(), "dsh 不得进入准入表");
    let message = refusal("dsh");
    // 断言英文原文（而不是中文子串）：错误文案只允许一种语言。
    assert!(message.contains("no `AgentConfig`"), "{message}");
    assert!(message.contains("dsh"), "{message}");
}

/// 未知 id 的拒绝信息**逐条列出可用的 agent id**（队长据此自我纠正）。
///
/// 保护的不变量：错误信息是给模型的提示，不是给日志的状态码。只说
/// "unknown agent" 会让队长在同一个拼写上反复重试。
#[test]
fn unknown_agent_refusal_lists_the_known_agent_ids() {
    let message = refusal("no-such-agent");
    assert!(message.contains("no-such-agent"), "{message}");
    for admission in ADMISSIONS {
        assert!(
            message.contains(admission.agent_id),
            "拒绝信息漏了 {}：{message}",
            admission.agent_id
        );
    }
    // 「已知但不可 spawn」的 id 也要点名（否则队长会一直拿 dsh 试）。
    assert!(message.contains("dsh"), "{message}");
}

/// 提交形态是**per-CLI 数据**（红线 15 同族）：只有 codex 实测需要 bracketed paste。
///
/// 两个方向都要有判据：
/// - codex 被改回 `Plain` ⇒ 它的 paste-burst 把窗口内的回车当成「粘贴里的换行」，
///   消息停在输入框（`research/00-evidence.md` §2）；
/// - 别的行被顺手改成 `BracketedPaste` ⇒ 不认这个转义的 TUI 会把 `ESC[200~` 当字面量
///   插进输入框 —— 比今天的形态更糟，而且同样是静默的。
#[test]
fn codex_uses_bracketed_paste_and_everyone_else_is_plain() {
    use crate::agent::team::delivery::PtySubmit;

    assert_eq!(
        admission_for("codex").expect("codex 已准入").pty_submit,
        PtySubmit::BracketedPaste,
        "codex 的 paste-burst 只认显式粘贴：裸正文 + `\\r` 会被吞成换行"
    );
    for row in ADMISSIONS.iter().filter(|row| row.agent_id != "codex") {
        assert_eq!(
            row.pty_submit,
            PtySubmit::Plain,
            "`{}` 的投递字节必须与改动前逐字节相同（未实测的 CLI 不进代码）",
            row.agent_id
        );
    }
    // 未登记的 id 不可能是一个成员；失败方向是「不变」（`Plain`），不是「包起来」。
    assert_eq!(pty_submit_for("no-such-agent"), PtySubmit::Plain);
}

/// 源码级护栏（红线 15）：per-CLI 事实在生产代码里**只能以表里一行的形式存在**。
///
/// 两条判据，各自堵一个方向：
///
/// 1. **无分支形状** —— `agent_id` 参与 `==` / `matches!` / `match` 的任意一个方向都算违规：
///    「哪些 CLI 支持 X」一旦变成代码分支，新增 CLI 就要改通用模块，测试也无法再枚举
///    全部 CLI 来问这个问题。
/// 2. **每个已准入 id 恰好出现一次** —— 词表里的 id 只允许出现在它自己那行的
///    `agent_id:` 字段上。再出现一次，就意味着有人把某条实测结论在别处又写了一遍
///    （典型：给某个 CLI 加一个 `side_effect` 白名单），而那条事实从此有两个源。
///
/// 只审**生产文件**（本测试文件不在扫描范围内）：测试自己的字面量是允许的（它们就是在断言矩阵）。
///
/// 用 `concat!` 拼接被禁字面量：否则**本测试自身的源码**会命中断言。
/// 别把它「简化」成一个完整字面量。
#[test]
fn per_cli_facts_live_only_in_the_table() {
    let production: String = [
        include_str!("mod.rs"),
        include_str!("types.rs"),
        include_str!("render.rs"),
        include_str!("capability.rs"),
        include_str!("table.rs"),
    ]
    .concat();

    for needle in [
        concat!("agent_id", " == "),
        concat!(" == ", "agent_id"),
        concat!("match ", "agent_id"),
        concat!("match admission.", "agent_id"),
        concat!("matches!(", "agent_id"),
        concat!("matches!(admission.", "agent_id"),
        concat!("agent_id", ".eq("),
        concat!(".eq(", "agent_id"),
    ] {
        assert!(
            !production.contains(needle),
            "admission 生产段里出现了按 agent id 分支的形状 `{needle}` —— \
             这类判断必须变成表里的一列（红线 15）"
        );
    }

    for row in ADMISSIONS {
        let literal = format!("\"{}\"", row.agent_id);
        let hits = production.matches(&literal).count();
        assert_eq!(
            hits, 1,
            "`{}` 在生产段出现 {hits} 次：per-CLI 事实只能作为表里的一行（红线 15）",
            row.agent_id
        );
    }
}
