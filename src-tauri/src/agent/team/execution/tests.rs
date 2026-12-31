//! `execution` 的单测。
//!
//! 私有判据（[`path_segment`] / [`refusal_for`] / [`resolve_cwd`] / `close_notes`）通过
//! `pub(super)` 对测试可见；其余经 [`super`] 的 `pub use` 门面取用。

use super::close::close_notes;
use super::spawn::{path_segment, refusal_for};
use super::*;
use crate::agent::team::admission::{render_argv, AgentAdmission, RenderContext};
use crate::agent::team::identity;
use crate::agent::team::mcp::protocol::TOKEN_HEADER;
use crate::agent::team::types::{McpInjection, Team};
use crate::common::error::AppError;
use std::path::{Path, PathBuf};

use crate::agent::team::admission::{McpTransport, MCP_CONFIG_PLACEHOLDER, MCP_URL_PLACEHOLDER};
use crate::agent::team::delivery::PtySubmit;
use crate::agent::team::fixtures::{fixture_member, fixture_team};
use crate::agent::team::manager::TeamManager;
use crate::agent::team::store::TeamStore;
use crate::agent::team::types::{
    MemberRole, MemberState, Persona, TaskRef, TeamMember, TeamState, TeamTask, TeamTaskState,
    Workspace,
};

const TEAM: &str = "tm_1";
const W1: &str = "w1@tm_1";
const W2: &str = "w2@tm_1";
const LEAD: &str = "lead@tm_1";
const MCP_URL: &str = "http://127.0.0.1:43210/team/mcp";
const TOKEN: &str = "0123456789abcdef0123456789abcdef";

/// 一个 worker，`agent_id` 可指定（测试按 CLI 的注入档分组）。
fn worker(agent_id: &str) -> TeamMember {
    TeamMember {
        agent_id: agent_id.into(),
        ..fixture_member(W1, TEAM)
    }
}

/// 一个队长行（与 `bootstrap::plan_team` 造出来的同一形状）。
fn lead(agent_id: &str) -> TeamMember {
    TeamMember {
        role: MemberRole::Lead,
        agent_id: agent_id.into(),
        ..fixture_member(LEAD, TEAM)
    }
}

/// 团队根指向真实存在且可规范化的目录（红线 13：由 tempdir 推导，不手写绝对路径）。
fn team_at(root: &Path) -> Team {
    Team {
        project_path: root.to_path_buf(),
        ..fixture_team(TEAM)
    }
}

fn tempdir() -> tempfile::TempDir {
    tempfile::tempdir().expect("tempdir")
}

/// 造一个「假仓库」布局（不跑 git）：主 checkout 的 `.git` 目录 + 一棵 linked worktree。
///
/// 判据只读 git 自己写下的两个事实（`.git` 是目录 / gitfile 的 `gitdir:` 行），所以夹具
/// 把形态造对即可；路径一律由 `tempdir()` 推导（红线 13）。
fn fake_repo(root: &Path, name: &str, worktree: &str) -> (PathBuf, PathBuf) {
    let checkout = root.join(name);
    std::fs::create_dir_all(checkout.join(".git").join("worktrees").join(worktree))
        .expect("fake .git layout");
    let tree = add_worktree(&checkout, root, name, worktree);
    (checkout, tree)
}

/// 给一个假仓库再加一棵 linked worktree（gitdir 指向 `<repo>/.git/worktrees/<name>`）。
fn add_worktree(checkout: &Path, root: &Path, repo: &str, worktree: &str) -> PathBuf {
    let git_dir = checkout.join(".git").join("worktrees").join(worktree);
    std::fs::create_dir_all(&git_dir).expect("fake worktree gitdir");
    let tree = root.join(format!("{repo}-{worktree}"));
    std::fs::create_dir_all(&tree).expect("fake worktree dir");
    std::fs::write(
        tree.join(".git"),
        format!("gitdir: {}\n", git_dir.display()),
    )
    .expect("fake gitfile");
    tree
}

// ══════════════════════════════════════════════════════════════
// 环境来源（v16）：按项目 id 精确查表，旧行才退回路径前缀
// ══════════════════════════════════════════════════════════════

/// v16 之后的行：环境**按项目 id** 查。
///
/// 夹具的团队根特意放在一个**不属于任何项目目录**的临时目录里（模拟 Neeko 自己的
/// 工作树 `~/.neeko/worktrees/<name>`）：这正是旧路径前缀规则永远匹配不上的形状。
/// 只要 `project_id` 在，环境来源就与那个路径无关。
#[test]
fn a_team_row_with_a_project_id_resolves_the_environment_by_id() {
    let tmp = tempdir();
    let team = Team {
        project_id: "p1".into(),
        ..team_at(tmp.path())
    };
    assert_eq!(
        environment_source(&team),
        EnvironmentSource::ProjectId("p1".into()),
        "有 id 就必须走 id，不得再看路径"
    );
}

/// v15 及更早的行（空 id）：只能退回路径前缀反查。
///
/// 断言的是**选择**（交给哪个参数），不是前缀规则本身 —— 那条规则属于项目域
/// （`core::project::environment_for_path`），本域不重写它。
#[test]
fn a_legacy_team_row_falls_back_to_the_path() {
    let tmp = tempdir();
    let team = Team {
        project_id: String::new(),
        ..team_at(tmp.path())
    };
    assert_eq!(
        environment_source(&team),
        EnvironmentSource::LegacyPath(tmp.path().to_path_buf()),
        "空 id = v16 之前建的行；退回的必须是团队根本身"
    );
}

/// 计划用的 Neeko 配置根（隔离配置目录落在它下面）。
///
/// **不要求存在**：`mkdir -p` 是执行层的事（本域只算计划）。
fn state_root(tmp: &tempfile::TempDir) -> PathBuf {
    tmp.path().join("neeko")
}

/// 多数用例只需要“团队根 = 临时目录”：把两个根接在一起，调用点只写成员。
///
/// `member_count = 0`：花名册为空时「池内可启动者」是最大值，所以这里测的是
/// **不受上限影响**的推导。
fn plan_for(tmp: &tempfile::TempDir, member: &TeamMember) -> Result<SpawnPlan, AppError> {
    plan_for_team(&team_at(tmp.path()), tmp, member, 0)
}

/// 同上，但团队行由调用方给（池 / 默认值 / 上限影响推导的用例用它）。
///
/// `resume = None`：绝大多数用例不关心续接（新开的对话是常态），需要续接的用例
/// 用 [`plan_for_team_resumed`]。
fn plan_for_team(
    team: &Team,
    tmp: &tempfile::TempDir,
    member: &TeamMember,
    member_count: u32,
) -> Result<SpawnPlan, AppError> {
    plan_member_spawn(
        team,
        member,
        MCP_URL,
        TOKEN,
        &state_root(tmp),
        member_count,
        None,
    )
}

/// 带续接片段的计划（`team_resume` 的形状：身份不变，只多一段 argv）。
fn plan_for_team_resumed(
    team: &Team,
    tmp: &tempfile::TempDir,
    member: &TeamMember,
    resume: &[&str],
) -> Result<SpawnPlan, AppError> {
    let resume: Vec<String> = resume.iter().map(|arg| (*arg).to_owned()).collect();
    plan_member_spawn(
        team,
        member,
        MCP_URL,
        TOKEN,
        &state_root(tmp),
        0,
        Some(&resume),
    )
}

/// happy path：三件套各自来自一个**已落库**的字段（+ 末尾的角色 preamble）。
///
/// cwd 断言对的是**规范化后**的临时目录：`resolve_cwd` 无条件规范化团队根（它是下面
/// `starts_with` 的信任边界），所以在 macOS 上 `/var/...` → `/private/var/...` 是**预期**
/// 行为，而不是测试的噪音。
#[test]
fn claude_plan_carries_env_argv_and_the_team_root() {
    let tmp = tempdir();
    let plan = plan_for(&tmp, &worker("claude-code")).expect("plan");

    assert_eq!(
        plan.cwd,
        std::fs::canonicalize(tmp.path()).expect("canonical"),
        "cwd 必须是规范化后的团队根（与 `starts_with` 判据同一个字符串身份）"
    );
    assert_eq!(
        plan.env,
        identity::member_env(
            TEAM,
            W1,
            &crate::common::paths::team_share_dir_under(&state_root(&tmp), TEAM,)
        )
    );
    // MCP 参数（两条）+ 角色 preamble 的参数（两条）。
    assert_eq!(plan.args.len(), 4, "{:?}", plan.args);
    assert_eq!(plan.args[0], "--mcp-config");
    // 凭证在 JSON 里 ⇒ 不需要 `credentials_env`，也没有隔离目录。
    assert!(
        plan.credentials_env.is_empty(),
        "{:?}",
        plan.credentials_env
    );
    assert_eq!(plan.config_dir, None);
    let config: serde_json::Value =
        serde_json::from_str(&plan.args[1]).expect("MCP 配置必须是合法 JSON");
    assert_eq!(config["mcpServers"][TEAM_SERVER_NAME]["type"], "http");
    assert_eq!(config["mcpServers"][TEAM_SERVER_NAME]["url"], MCP_URL);
    assert_eq!(
        config["mcpServers"][TEAM_SERVER_NAME]["headers"][TOKEN_HEADER],
        TOKEN
    );
}

/// **position 契约**：续接片段紧跟 program（`args[0..]` 的最前面）。
///
/// codex 是这条契约的钉子：它的 `resume` 是**子命令**，把它追加到启动行末尾会被当成
/// `PROMPT` 位置参数（2026-11-11 实测）—— 于是「恢复」起来的是一个以 `resume` 为开场白
/// 的新对话，而用户看到的是一个空白聊天框。
#[test]
fn planning_a_resumed_member_puts_the_fragment_right_after_the_program() {
    let tmp = tempdir();
    let team = team_at(tmp.path());
    let plan =
        plan_for_team_resumed(&team, &tmp, &worker("codex"), &["resume", "s1"]).expect("plan");

    assert_eq!(&plan.args[..2], ["resume", "s1"], "{:?}", plan.args);
    // MCP 参数（`-c …`）紧跟在片段之后，preamble 仍在最后。
    assert_eq!(plan.args[2], "-c", "{:?}", plan.args);
    let preamble = plan.args.last().expect("preamble 在末尾");
    assert!(
        preamble.contains("You are a worker of Neeko team"),
        "preamble 必须是最后一个参数：{preamble}"
    );
}

/// `resume = None` 时的启动行**逐字节等于旧输出**：`mcp → prompt → bypass`。
///
/// 反例（本用例挡的正是它）：把旁路开关挪到 preamble 之前 / 之后再加一段别的顺序 ——
/// 那会改变今天每一家 CLI 都被实测过的参数序，而症状只在「成员起来后行为怪」时显形。
#[test]
fn planning_a_fresh_member_is_byte_identical_to_before() {
    let tmp = tempdir();
    let member = TeamMember {
        approval_policy: crate::agent::team::types::ApprovalPolicy::Bypass,
        ..worker("claude-code")
    };
    let plan = plan_for(&tmp, &member).expect("plan");

    assert_eq!(plan.args.len(), 5, "{:?}", plan.args);
    assert_eq!(plan.args[0], "--mcp-config");
    assert_eq!(plan.args[2], "--append-system-prompt");
    assert!(
        plan.args[3].contains("You are a worker of Neeko team"),
        "{:?}",
        plan.args[3]
    );
    assert_eq!(
        plan.args[4], "--dangerously-skip-permissions",
        "旁路开关仍在最后（per-CLI 数据，位置由本层定）"
    );
    assert!(
        !plan
            .args
            .iter()
            .any(|arg| arg == "--resume" || arg == "resume"),
        "新开的对话不得带续接片段：{:?}",
        plan.args
    );
}

/// 新开 vs 续接：**差异只有那一段 argv**（cwd / env / 凭证 env / 隔离目录全同）。
///
/// 这就是「恢复 = 用同一份身份 + 同一份原生 id 重建资源」的机器形式：两个计划只该在
/// 「接着哪个对话」上不同。
#[test]
fn the_only_argv_difference_between_fresh_and_resumed_is_the_fragment() {
    let tmp = tempdir();
    let team = team_at(tmp.path());
    let member = worker("codex");
    let fresh = plan_for_team(&team, &tmp, &member, 0).expect("fresh");
    let fragment = ["resume", "s1"];
    let resumed = plan_for_team_resumed(&team, &tmp, &member, &fragment).expect("resumed");

    assert_eq!(
        resumed.args[fragment.len()..],
        fresh.args[..],
        "片段之后必须逐字节相等：{:?} vs {:?}",
        resumed.args,
        fresh.args
    );
    assert_eq!(&resumed.args[..fragment.len()], fragment);
    assert_eq!(fresh.cwd, resumed.cwd);
    assert_eq!(fresh.env, resumed.env);
    assert_eq!(fresh.credentials_env, resumed.credentials_env);
    assert_eq!(fresh.config_dir, resumed.config_dir);
}

/// qoder 额外要 `--strict-mcp-config`（模板是数据，不是通用模板的特例分支）。
#[test]
fn qoder_plan_appends_its_strict_flag() {
    let tmp = tempdir();
    let plan = plan_for(&tmp, &worker("qoder")).expect("plan");
    // 三条 MCP 参数 + 两条 preamble 参数（preamble 一律在**末尾**）。
    assert_eq!(plan.args.len(), 5, "{:?}", plan.args);
    assert_eq!(plan.args[2], "--strict-mcp-config");
}

/// 队长/成员都拿到**角色** preamble，而且它追加在 argv **末尾**。
///
/// 保护的不变量（本轮要修的那个故障）：没有这段文本，起来的是一个不知道自己是队长
/// 的裸 CLI —— 它不会派活、不会 `task_wait`，用户看到的只是一个普通会话。末尾是
/// 与 MCP 参数的分界：先「怎么连上工具面」，后「你是队里的谁」，且 MCP 参数保持一个
/// 连续前缀（排查时肉眼可比对）。
#[test]
fn a_lead_spawn_appends_the_preamble_argv() {
    let tmp = tempdir();
    let plan = plan_for(&tmp, &lead("claude-code")).expect("plan");
    let len = plan.args.len();
    assert_eq!(
        plan.args[len - 2],
        "--append-system-prompt",
        "{:?}",
        plan.args
    );
    let text = &plan.args[len - 1];
    assert!(text.contains("You are the lead of Neeko team"), "{text}");
    assert!(text.contains("team_wait"), "队长版必须点名阻塞等待：{text}");
    assert!(text.contains(LEAD), "preamble 必须带上 member id：{text}");
    // 前面仍是那两条 MCP 参数（preamble 没有把它们挤掉）。
    assert_eq!(plan.args[0], "--mcp-config");
    assert!(plan.args[1].contains("mcpServers"));
}

/// preamble 只广告**池内**的 CLI：向队长列一个池外的选项，等于让它挑一个永远被拒的
/// 选项（`team_spawn` 的池子校验会拒绝它）。
///
/// 两条判据：池子只有 `["pi"]` 时 `claude-code` **不出现**；空池（= 不限制）时
/// 全部可启动项都在。夹具团队根由 `tempdir()` 推导（红线 13）。
#[test]
fn the_lead_preamble_only_advertises_the_teams_pool() {
    use crate::agent::team::fixtures::fixture_team_configured;
    use crate::agent::team::types::TeamConfig;

    let tmp = tempdir();
    let restricted = Team {
        project_path: tmp.path().to_path_buf(),
        ..fixture_team_configured(
            TEAM,
            &TeamConfig {
                allowed_agent_ids: vec!["pi".into()],
                ..TeamConfig::default()
            },
        )
    };
    let plan = plan_for_team(&restricted, &tmp, &lead("claude-code"), 0).expect("plan");
    let text = plan.args.last().expect("preamble 在末尾");
    assert!(text.contains("pi (tier"), "池内的 pi 必须被广告：{text}");
    // 注意不能用裸名字断言：preamble 的身份行里本来就有队长自己的 `agent_id`
    // （`The CLI agent \`claude-code\``）—— 要断言的是**可 spawn 清单**里没有它。
    assert!(
        !text.contains("claude-code (tier"),
        "池外的 claude-code 不得出现在队长版的可 spawn 清单里：{text}"
    );

    // 空池 = 不限制 ⇒ 全部可启动项都出现（两个已知 A 档成员各断言一次）。
    let open = team_at(tmp.path());
    let plan = plan_for_team(&open, &tmp, &lead("claude-code"), 0).expect("plan");
    let text = plan.args.last().expect("preamble 在末尾");
    for agent_id in ["claude-code", "pi"] {
        assert!(
            text.contains(&format!("{agent_id} (tier")),
            "空池必须广告 {agent_id}：{text}"
        );
    }
}

/// `member_count` 走到 `options_for`（而不是被丢掉）：它决定 `TeamOptions.member_count`。
///
/// 这条只看“参数有没有真的被用上”——它不改变 preamble 的成员清单（清单只由池子过滤），
/// 而「成员数与上限的比较」在下游（`team_spawn` 与面板）才发生。断言点是一个可见差异：
/// 同一个团队、同一个成员，不同 `member_count` 得到相同的清单（证明清单不受它影响），
/// 而 `options_for` 那一侧有它自己的断言（见 `options` 模块）。
#[test]
fn the_preamble_does_not_depend_on_the_member_count() {
    let tmp = tempdir();
    let team = team_at(tmp.path());
    let empty = plan_for_team(&team, &tmp, &lead("claude-code"), 0).expect("plan");
    let full = plan_for_team(&team, &tmp, &lead("claude-code"), 3).expect("plan");
    assert_eq!(empty.args, full.args);
}

/// 成员侧：同一份 preamble 机制，文本**不是**队长的（它不该去派活）。
#[test]
fn a_worker_spawn_gets_the_worker_preamble() {
    let tmp = tempdir();
    let plan = plan_for(&tmp, &worker("claude-code")).expect("plan");
    let text = plan.args.last().expect("最后一条是 preamble");
    assert!(text.contains("You are a worker of Neeko team"), "{text}");
    assert!(!text.contains("You are the lead"), "{text}");
    // 成员版不得收到「你可以 spawn 谁来干活」那份清单。
    assert!(!text.contains("Worker CLIs you can spawn"), "{text}");
}

/// 能当成员但**不能**收系统提示的 CLI ⇒ 当队长必须被拒。
///
/// 用**合成行**而不是表里的一行：今天表里能起成员的 5 家都验过 `prompt_argv`（数据
/// 是对的），而这条判据必须在「明天的第 6 家」上也成立。
#[test]
fn a_cli_without_a_preamble_cannot_be_a_lead() {
    let row = synthetic_without_prompt();
    assert_eq!(row.launch_refusal(), None, "作为成员它起得来（有 MCP 面）");
    let why = refusal_for(MemberRole::Lead, &row).expect("当队长必须被拒绝");
    assert!(why.contains("prompt_argv"), "{why}");
    assert!(
        why.contains("never learns it is a lead"),
        "理由必须说清「会起来一个不动的会话」：{why}"
    );
}

/// 同一个空模板，成员侧**不拒绝**：成员的第一条上下文可以由 `team_send` 带来。
///
/// 这就是队长/成员的不对称。两个方向都需要一条断言 —— 只测「队长被拒」会让判据
/// 演化成「空模板一律拒绝」，而那会把能跑的成员挡在外面。
#[test]
fn a_worker_without_a_preamble_is_still_spawned() {
    let row = synthetic_without_prompt();
    assert_eq!(
        refusal_for(MemberRole::Worker, &row),
        None,
        "成员侧空模板必须放行"
    );
}

/// 合成一行：能起成员（`Argv` + MCP 面）、但 `prompt_argv` 为空。
fn synthetic_without_prompt() -> AgentAdmission {
    AgentAdmission {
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
    }
}

/// 端点的渲染值里可以有 `{{url}}` / `{{mcp_config}}`，但 `args` 里**不得**出现任何
/// 未渲染的占位符字面量（`{{preamble}}` 拼错时最典型）。
#[test]
fn no_unrendered_placeholder_survives_in_the_argv() {
    for member in [
        lead("claude-code"),
        worker("claude-code"),
        worker("codex"),
        worker("pi"),
    ] {
        let tmp = tempdir();
        let plan = plan_for(&tmp, &member).expect("plan");
        for arg in &plan.args {
            assert!(
                !arg.contains(MCP_URL_PLACEHOLDER) && !arg.contains(MCP_CONFIG_PLACEHOLDER),
                "argv 里留下了未渲染的占位符：{arg}"
            );
            assert!(
                !arg.contains("{{preamble}}"),
                "argv 里留下了未渲染的 `{{{{preamble}}}}`：{arg}"
            );
        }
    }
}

/// 凭证**只在启动参数里**，不进 env：env 会被子进程继承、会进 `/proc/<pid>/environ`。
#[test]
fn the_token_never_appears_in_the_env() {
    let tmp = tempdir();
    let plan = plan_for(&tmp, &worker("claude-code")).expect("plan");
    for (key, value) in &plan.env {
        assert!(
            !value.contains(TOKEN),
            "env `{key}` 里出现了凭证明文 —— 凭证只允许出现在启动参数里"
        );
    }
    // 反向：它确实在启动参数的那段 JSON 里（否则成员连不上）。
    assert!(plan.args.iter().any(|arg| arg.contains(TOKEN)));
}

/// codex：凭证走**唯一**的 env 例外，且 argv 里放的是 env **名字**。
///
/// 三条判据缺一不可：
/// ① `credentials_env` 恰好一条（多一条 = 又多一份落进 `/proc/<pid>/environ` 的秘密）；
/// ② 它的 key 与 argv 里渲染出的那个名字是**同一个字符串**（不同就是 401）；
/// ③ 那个名字就是 [`identity::TEAM_TOKEN_ENV`] 常量（不是任何一处手写字面量）。
#[test]
fn codex_plan_puts_the_token_into_the_credentials_env_only() {
    let tmp = tempdir();
    let plan = plan_for(&tmp, &worker("codex")).expect("plan");

    assert_eq!(plan.credentials_env.len(), 1, "{:?}", plan.credentials_env);
    assert_eq!(plan.credentials_env[0].0, identity::TEAM_TOKEN_ENV);
    assert_eq!(plan.credentials_env[0].1, TOKEN);
    // argv 里只有名字，没有明文。
    assert!(
        plan.args.iter().all(|arg| !arg.contains(TOKEN)),
        "codex 的 argv 不该带明文：{:?}",
        plan.args
    );
    let env_name_in_argv = plan
        .args
        .iter()
        .find_map(|arg| arg.split_once("bearer_token_env_var=\""))
        .map(|(_, rest)| rest.trim_end_matches('"').to_owned())
        .expect("argv 里必须有 bearer_token_env_var");
    assert_eq!(
        env_name_in_argv, plan.credentials_env[0].0,
        "argv 里的 env 名与注入的 env key 必须同源"
    );
    // 身份 env 里仍然没有凭证（两份 env 刻意分开）。
    assert!(plan.env.iter().all(|(_, value)| !value.contains(TOKEN)));
    assert_eq!(plan.config_dir, None, "codex 不写任何配置文件");
}

/// pi：MCP 参数为空，副作用计划全在 `config_dir` 里（并落在**调用方给的**根下）。
///
/// 保护的不变量：
/// ① 目录根来自调用方（`state_root`）—— 域里硬编码临时目录会让配置被系统清理掉；
/// ② 重定向 env 与目录是同一个字符串（`mcp add` 写的与 PTY 读的必须是同一处）；
/// ③ `add_args` 已是**渲染后**的真实参数（含端点与凭证），执行层不再拼字符串；
/// ④ 镜像源是用户自己的配置目录，且**不镜像**会话目录（数据行里没有它）；
/// ⑤ `args` 里只有角色 preamble 那两条 —— **不得**混进 MCP 参数（pi 的 MCP 配置走
///    隔离目录，`--mcp-config` 不是它的语法）。
#[test]
fn pi_plan_provisions_an_isolated_config_directory() {
    let tmp = tempdir();
    let plan = plan_for(&tmp, &worker("pi")).expect("plan");

    assert_eq!(plan.args[0], "--append-system-prompt", "{:?}", plan.args);
    assert_eq!(plan.args.len(), 2, "{:?}", plan.args);
    assert!(
        plan.args[1].contains("You are a worker of Neeko team"),
        "第二条必须是角色 preamble：{:?}",
        plan.args
    );
    assert!(
        plan.args.iter().all(|arg| !arg.contains("mcpServers")),
        "pi 的 MCP 配置不得从启动参数进去（那是隔离目录的事）：{:?}",
        plan.args
    );
    assert!(plan.credentials_env.is_empty(), "凭证写在 mcp.json 里");

    let cfg = plan.config_dir.expect("pi 必须有隔离目录计划");
    let expected_dir = state_root(&tmp).join("team").join(TEAM).join("w1_tm_1");
    assert_eq!(
        cfg.dir, expected_dir,
        "目录根必须来自调用方给的 `state_root`"
    );
    assert_eq!(cfg.mcp_file, "mcp.json");
    assert_eq!(
        cfg.add_env,
        vec![(
            "PI_CODING_AGENT_DIR".to_owned(),
            cfg.dir.to_string_lossy().to_string()
        )],
        "重定向 env 与目录必须是同一个字符串身份"
    );
    assert_eq!(cfg.add_args.first().map(String::as_str), Some("mcp"));
    assert!(
        cfg.add_args.iter().any(|arg| arg.contains(TOKEN)),
        "`mcp add` 的参数里必须有凭证（否则写出的配置连不上）：{:?}",
        cfg.add_args
    );
    assert!(
        cfg.mirror_source.ends_with(".pi/agent"),
        "镜像源是用户自己的配置目录：{:?}",
        cfg.mirror_source
    );
    assert!(cfg.mirror.contains(&"auth.json"), "登录态必须镜像");
    assert!(
        !cfg.mirror.iter().any(|entry| entry.contains("session")),
        "会话目录不镜像（团队成员的历史与用户自己的分开）：{:?}",
        cfg.mirror
    );
}

/// codex 的覆盖项里那个 server 名必须与**下发 JSON 用的** server 名一致。
///
/// 保护的不变量：两处各写一个字面量（`mcp_servers.<name>…` 与 `TEAM_SERVER_NAME`）是
/// **不可避免的**（模板是 `&'static str`，不能在编译期拼接），所以要有一条用例把它们
/// 钉在一起 —— 否则改名时只有一侧会改，成员命令行里会多出一个没人知道的 server。
#[test]
fn codex_overrides_name_the_same_server_as_the_handed_out_json() {
    let tmp = tempdir();
    let plan = plan_for(&tmp, &worker("codex")).expect("plan");
    for arg in &plan.args {
        if arg.contains("mcp_servers.") {
            assert!(
                arg.contains(&format!("mcp_servers.{TEAM_SERVER_NAME}.")),
                "`{arg}` 里的 server 名必须等于 TEAM_SERVER_NAME={TEAM_SERVER_NAME}"
            );
        }
    }
}

/// 成员名里的危险字符不得把隔离目录变成任意路径（`name` 只保证不含 `@` 与控制字符）。
///
/// 保护的不变量：`/` 会让目录名变成嵌套路径（`create_dir_all` 在别处建目录）；
/// 空 / `.` / `..` 会让 `create_dir_all` 落到意料之外的位置。
#[test]
fn config_dir_segments_are_sanitised() {
    assert_eq!(path_segment("w1_tm_1"), "w1_tm_1");
    assert_eq!(path_segment("a/b"), "a_b");
    assert_eq!(path_segment(".."), "member");
    assert_eq!(path_segment(""), "member");
    assert_eq!(path_segment("a b:c"), "a_b_c");
    assert_eq!(path_segment(&"x".repeat(200)).chars().count(), 96);
}

/// persona（v19）：快照文本附加在成员 argv 末尾的 preamble 里；
/// 无人设时 preamble 与旧输出**逐字节一致**（可选能力不得改变既有成员的启动参数）。
#[test]
fn a_member_with_a_persona_gets_it_in_its_preamble_argv() {
    let tmp = tempdir();
    let base_plan = plan_for(&tmp, &fixture_member(W1, TEAM)).expect("plan");
    let base_preamble = base_plan.args.last().expect("preamble 在末尾").clone();

    let member = TeamMember {
        persona: Some(Persona {
            name: "研究员".into(),
            preamble: "Research only; never edit production code.".into(),
        }),
        ..fixture_member(W1, TEAM)
    };
    let plan = plan_for(&tmp, &member).expect("plan");
    let preamble = plan.args.last().expect("preamble 在末尾");
    assert!(
        preamble.starts_with(base_preamble.as_str()),
        "persona 必须附加在骨架之后：{preamble}"
    );
    assert!(preamble.contains("Research only"), "{preamble}");
    assert!(preamble.contains("Your persona in this team"), "{preamble}");
}

/// worktree 成员：cwd 是该路径（已规范化），且必须落在团队根之内。
#[test]
fn worktree_inside_the_team_root_becomes_the_cwd() {
    let tmp = tempdir();
    let wt = tmp.path().join("wt-w1");
    std::fs::create_dir_all(&wt).expect("worktree dir");
    let member = TeamMember {
        workspace: Workspace::Worktree { path: wt.clone() },
        ..fixture_member(W1, TEAM)
    };

    let plan = plan_for(&tmp, &member).expect("plan");
    assert_eq!(
        plan.cwd,
        std::fs::canonicalize(&wt).expect("canonical"),
        "cwd 必须已规范化（否则 `starts_with` 在符号链接上会给出相反的答案）"
    );
}

/// 同仓的 linked worktree（落在团队根**之外**）⇒ 接受。P4 之前这里一律被拒。
#[test]
fn a_linked_worktree_of_the_same_repository_is_accepted() {
    let tmp = tempdir();
    let (checkout, worktree) = fake_repo(tmp.path(), "repo", "wt-a");
    let member = TeamMember {
        workspace: Workspace::Worktree {
            path: worktree.clone(),
        },
        ..fixture_member(W1, TEAM)
    };

    let plan = plan_for_team(&team_at(&checkout), &tmp, &member, 0).expect("同仓工作树必须被接受");
    assert_eq!(
        plan.cwd,
        std::fs::canonicalize(&worktree).expect("canonical"),
        "cwd 必须是规范化后的工作树路径"
    );
}

/// 团队根本身是工作树时，同仓的姊妹工作树仍被接受（团队根的仓库身份要能推出来）。
#[test]
fn a_team_root_that_is_itself_a_worktree_accepts_its_siblings() {
    let tmp = tempdir();
    let (checkout, wt_a) = fake_repo(tmp.path(), "repo", "wt-a");
    add_worktree(&checkout, tmp.path(), "repo", "wt-b");
    let sibling = tmp.path().join("repo-wt-b");
    let member = TeamMember {
        workspace: Workspace::Worktree {
            path: sibling.clone(),
        },
        ..fixture_member(W1, TEAM)
    };

    let plan = plan_for_team(&team_at(&wt_a), &tmp, &member, 0).expect("同仓姊妹工作树必须被接受");
    assert_eq!(
        plan.cwd,
        std::fs::canonicalize(&sibling).expect("canonical")
    );
}

/// 同仓的主 checkout 也是一个合法的成员工作区（它就是 `.git` 是目录的那一棵树）。
#[test]
fn the_main_checkout_of_the_same_repository_is_accepted() {
    let tmp = tempdir();
    let (checkout, wt_a) = fake_repo(tmp.path(), "repo", "wt-a");
    let member = TeamMember {
        workspace: Workspace::Worktree {
            path: checkout.clone(),
        },
        ..fixture_member(W1, TEAM)
    };

    let plan = plan_for_team(&team_at(&wt_a), &tmp, &member, 0).expect("主 checkout 必须被接受");
    assert_eq!(
        plan.cwd,
        std::fs::canonicalize(&checkout).expect("canonical")
    );
}

/// 红线 8：另一个仓库的工作树一律拒绝（否则等于给成员一个任意的 cwd）。
#[test]
fn a_worktree_of_another_repository_is_rejected() {
    let tmp = tempdir();
    let (checkout, _) = fake_repo(tmp.path(), "repo", "wt-a");
    let (_, foreign) = fake_repo(tmp.path(), "other", "wt-b");
    let member = TeamMember {
        workspace: Workspace::Worktree { path: foreign },
        ..fixture_member(W1, TEAM)
    };

    let err =
        plan_for_team(&team_at(&checkout), &tmp, &member, 0).expect_err("异仓的工作树必须被拒绝");
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(
        err.to_string()
            .contains("not a worktree of this team's repository")
            || err.to_string().contains("nor a worktree"),
        "{err}"
    );
}

/// 团队根之外的普通目录（不是任何工作树）⇒ 拒绝（团队根里仍是允许面）。
#[test]
fn a_plain_directory_outside_the_team_root_is_rejected() {
    let team_tmp = tempdir();
    let (checkout, _) = fake_repo(team_tmp.path(), "repo", "wt-a");
    let outside_tmp = tempdir();
    let member = TeamMember {
        workspace: Workspace::Worktree {
            path: outside_tmp.path().to_path_buf(),
        },
        ..fixture_member(W1, TEAM)
    };

    let err = plan_for_team(&team_at(&checkout), &team_tmp, &member, 0)
        .expect_err("团队根之外的普通目录必须被拒绝");
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(
        err.to_string()
            .contains("nor a worktree of this team's repository")
            || err.to_string().contains("nor a worktree"),
        "{err}"
    );
}

/// 团队根不是 git 仓库时，外部 worktree 无法被证明归属 ⇒ 明确拒绝（不静默放行）。
#[test]
fn an_outside_worktree_needs_a_git_team_root() {
    let tmp = tempdir();
    let (_, worktree) = fake_repo(tmp.path(), "repo", "wt-a");
    let plain_root = tempdir();
    let member = TeamMember {
        workspace: Workspace::Worktree { path: worktree },
        ..fixture_member(W1, TEAM)
    };

    let err = plan_for(&plain_root, &member).expect_err("非 git 团队根 + 外部路径");
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(err.to_string().contains("not a git working tree"), "{err}");
}

/// 不存在的 worktree 路径 → `InvalidInput`（不静默回退到团队根）。
#[test]
fn a_missing_worktree_path_is_rejected() {
    let tmp = tempdir();
    let member = TeamMember {
        workspace: Workspace::Worktree {
            path: tmp.path().join("does-not-exist"),
        },
        ..fixture_member(W1, TEAM)
    };
    let err = plan_for(&tmp, &member).expect_err("不存在的路径必须被拒绝");
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(
        err.to_string()
            .contains("cannot be used as a working directory"),
        "{err}"
    );
}

/// 未实现的注入档一律拒绝，且错误里点名档位（看日志就知道是哪种）。
///
/// 注意这里**不再包含 codex**：它已从 `Subcommand`（写全局 `config.toml`）改为
/// `Argv`（`-c` 覆盖，不写文件）—— 这正是本步要拆出来的两种能力。
#[test]
fn subcommand_and_config_file_agents_are_refused() {
    let tmp = tempdir();
    // `reasonix` 不列在这里：它连传输都没有，先被「没有 MCP 面」那一句拦下
    // （见 `agents_without_an_mcp_surface_are_refused`）。
    for (agent_id, mode) in [
        ("grok", "Subcommand"),
        ("opencode", "Subcommand"),
        ("gemini", "ConfigFile"),
    ] {
        let err = plan_for(&tmp, &worker(agent_id)).expect_err("未实现的注入档必须被拒绝");
        assert!(
            matches!(err, AppError::Unsupported(_)),
            "{agent_id}: {err:?}"
        );
        assert!(
            err.to_string().contains(mode),
            "{agent_id} 的错误信息必须点名注入档：{err}"
        );
    }
}

/// 今天能起的两档都不拒绝（`Argv` 与 `ConfigDir`）：拒绝判据变宽会把能跑的 CLI 挡在外面。
#[test]
fn both_implemented_gears_can_be_planned() {
    let tmp = tempdir();
    for agent_id in ["claude-code", "codebuddy", "qoder", "codex", "pi"] {
        plan_for(&tmp, &worker(agent_id))
            .unwrap_or_else(|err| panic!("{agent_id} 今天应该能起：{err}"));
    }
}

/// 无 MCP 面的 CLI（`omp` / `reasonix`）拒绝：起得来也收不到任务。
#[test]
fn agents_without_an_mcp_surface_are_refused() {
    let tmp = tempdir();
    for agent_id in ["omp", "reasonix"] {
        let err = plan_for(&tmp, &worker(agent_id)).expect_err("无 MCP 面必须拒绝");
        assert!(
            matches!(err, AppError::Unsupported(_)),
            "{agent_id}: {err:?}"
        );
        assert!(
            err.to_string().contains("no MCP surface"),
            "{agent_id}: {err}"
        );
    }
}

/// 成员行与团队不匹配 → `InvalidInput`（防御性：跨队 spawn 等于让 A 队扮演 B 队）。
#[test]
fn a_member_of_another_team_is_rejected() {
    let tmp = tempdir();
    let member = fixture_member(W1, "tm_other");
    let err = plan_for(&tmp, &member).expect_err("跨队成员必须被拒绝");
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
}

/// 占位符可以**嵌在更长的参数里**（pi 的 header 就是 `KEY={{token}}`）。
///
/// 旧行为（只替换“整元素等于占位符”）会把 `{{token}}` 原样发给 CLI，于是成员带一个
/// 无效 header 启动 —— 错误在 401 那一层才出现，离家很远。
#[test]
fn placeholders_are_substituted_inside_arguments_too() {
    let ctx = RenderContext::new("{}".to_owned(), "u", "t", Some("role"));
    let args =
        render_argv(&["--x", MCP_CONFIG_PLACEHOLDER, "prefix-{{url}}"], &ctx).expect("render");
    assert_eq!(args[0], "--x");
    assert_eq!(args[1], "{}");
    assert_eq!(args[2], "prefix-u");
}

// ─────────────── `apply_effect`：领域副作用 → 动手（AC14 的接线判据） ───────────────

/// 记录端口：把「谁被要求做什么」按发生顺序记下来。
///
/// 一个类型同时实现两个端口是刻意的 —— 它们就是同一个角色的两半，拆成两个假体会让
/// 「`admit` 与 `spawn` 的先后」这条契约在测试里也无处安放。
struct Recorder {
    calls: std::sync::Mutex<Vec<String>>,
    token: &'static str,
    spawn_error: Option<&'static str>,
    /// `Some(message)` ⇒ 每一次 `close` 都失败（关闭的失败面 / 顺序判据）。
    close_error: Option<&'static str>,
}

impl Recorder {
    fn new() -> Self {
        Self {
            calls: std::sync::Mutex::new(Vec::new()),
            token: "issued-token",
            spawn_error: None,
            close_error: None,
        }
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().expect("calls").clone()
    }

    fn record(&self, call: String) {
        self.calls.lock().expect("calls").push(call);
    }
}

#[async_trait::async_trait]
impl CredentialLedger for Recorder {
    async fn admit(&self, member_id: &str) -> Result<String, AppError> {
        self.record(format!("admit:{member_id}"));
        Ok(self.token.to_owned())
    }

    async fn refresh(&self) -> Result<(), AppError> {
        self.record("refresh".to_owned());
        Ok(())
    }
}

#[async_trait::async_trait]
impl MemberExecutor for Recorder {
    async fn spawn(
        &self,
        member_id: &str,
        token: &str,
        resume_argv: Option<Vec<String>>,
    ) -> Result<String, AppError> {
        self.record(format!(
            "spawn:{member_id}:{token}:{}",
            resume_argv.map_or_else(|| "fresh".to_owned(), |argv| argv.join(" "))
        ));
        match self.spawn_error {
            Some(message) => Err(AppError::Terminal(message.to_owned())),
            None => Ok(format!("term-{member_id}")),
        }
    }

    async fn deliver(&self, member_id: &str, message: &str) -> Result<(), AppError> {
        self.record(format!("deliver:{member_id}:{message}"));
        Ok(())
    }

    async fn close(&self, member_id: &str) -> Result<(), AppError> {
        self.record(format!("close:{member_id}"));
        match self.close_error {
            Some(message) => Err(AppError::Terminal(message.to_owned())),
            None => Ok(()),
        }
    }
}

/// 一个团队 + 队长 + 两名 worker（夹具成员的 `token_hash` 非空 = 已签发凭证）。
fn seeded_manager() -> std::sync::Arc<TeamManager> {
    let manager = TeamManager::new(TeamStore::open_in_memory().expect("in-memory store"));
    manager.create_team(fixture_team(TEAM)).expect("team");
    for (id, role) in [
        (LEAD, MemberRole::Lead),
        (W1, MemberRole::Worker),
        (W2, MemberRole::Worker),
    ] {
        manager
            .add_member(TeamMember {
                role,
                ..fixture_member(id, TEAM)
            })
            .expect("member");
    }
    std::sync::Arc::new(manager)
}

/// 一个**已被 `W1` 认领**的任务（`reclaim_count = 2`，用来证明关闭不改它）。
fn claimed_task(manager: &TeamManager, task_id: &str, member_id: &str) {
    manager
        .create_task(TeamTask {
            id: task_id.into(),
            team_id: TEAM.into(),
            title: "do it".into(),
            body: "body".into(),
            state: TeamTaskState::Pending,
            owner: None,
            assignee: None,
            workspace: Workspace::Shared,
            depends_on: vec![],
            claimed_at: None,
            lease_ttl: 1800,
            summary: None,
            summary_truncated: false,
            artifacts: vec![],
            reclaim_count: 2,
        })
        .expect("task");
    manager
        .claim_task(&TaskRef::new(TEAM, task_id), member_id, 1_000)
        .expect("claim");
}

/// `team_spawn` 的结果 → 执行层要做的那件事。
fn start_member_effect(member_id: &str) -> Effect {
    Effect::StartMember {
        member_id: member_id.to_owned(),
    }
}

/// `team_send` 的结果 → 执行层要做的那件事（`text` 由决定层拼好，见 `dispatch::send`）。
fn deliver_effect(from: &str, to: &str, message: &str) -> Effect {
    Effect::Deliver {
        to: to.to_owned(),
        text: crate::agent::team::delivery::delivery_text(from, message),
    }
}

/// 决定层对单成员关闭给出的计划（`targets` 还空着 —— 目标由 `member_id` 指明）。
fn closed_member(member_id: &str) -> Effect {
    Effect::Close(ClosePlan {
        team_id: TEAM.to_owned(),
        member_id: Some(member_id.to_owned()),
        targets: Vec::new(),
        team_state: TeamState::Open,
        notes: vec!["a note from the decision layer".to_owned()],
    })
}

/// 走一遍决定层的整队关闭前置（`open → closing`），返回待关列表。
///
/// 生产路径上这一步发生在 `plan_close` 里（`begin_team_close`）；本模块的用例
/// 只负责「动手」那一半，所以在这里显式补上 —— 跳过它会被 `finish_team_close`
/// 以 `Conflict` 拒绝（那正是状态机在起作用）。
fn begin_close(manager: &TeamManager) -> Vec<String> {
    manager
        .begin_team_close(TEAM, crate::common::utils::time::now_millis())
        .expect("begin_team_close")
}

/// 决定层对整队关闭给出的计划（`targets` = 待关列表，`team_state` = `closing`）。
fn closed_team(targets: &[&str]) -> Effect {
    Effect::Close(ClosePlan {
        team_id: TEAM.to_owned(),
        member_id: None,
        targets: targets.iter().map(|id| (*id).to_owned()).collect(),
        team_state: TeamState::Closing,
        notes: Vec::new(),
    })
}

fn rt() -> crate::common::runtime::AppRuntime {
    crate::common::runtime::AppRuntime::from_handle(tokio::runtime::Handle::current())
}

/// 取关闭执行之后的事实（其余结局都是测试自己的写法错误）。
fn closed_outcome(outcome: EffectOutcome) -> CloseOutcome {
    match outcome {
        EffectOutcome::Closed(closed) => closed,
        other => panic!("必须回 Closed，实际 {other:?}"),
    }
}

/// `StartMember`：**先**认门**再**起进程，且把刚签发的明文交过去。
///
/// 顺序是契约：反过来的话成员的首次工具调用会 401（它就在那个窗口里刚启动）。
#[tokio::test]
async fn starting_a_member_admits_first_then_spawns_with_that_token() {
    let recorder = Recorder::new();
    let manager = seeded_manager();
    let outcome = apply_effect(
        &rt(),
        &recorder,
        &recorder,
        &manager,
        &start_member_effect(W1),
    )
    .await
    .expect("apply");

    assert_eq!(outcome, EffectOutcome::Applied, "起进程之后回复就是事实");
    assert_eq!(
        recorder.calls(),
        vec![
            format!("admit:{W1}"),
            format!("spawn:{W1}:issued-token:fresh"),
        ],
        "顺序与载荷都是契约：认门在前，明文只在 spawn 的入参里出现；\
         `team_spawn` 永远新开对话（续接只走 `team_resume`）"
    );
}

/// `Deliver`：**执行层收到的就是接收方看到的那一行**（正文逐字，不多不少）。
///
/// 反例（本用例挡的正是它）：`team_send` 只走到「已校验」而没有任何消费方 ——
/// 队长以为消息送达，成员一个字节也没收到。
#[tokio::test]
async fn delivering_a_message_reaches_the_executor() {
    let recorder = Recorder::new();
    let manager = seeded_manager();
    let outcome = apply_effect(
        &rt(),
        &recorder,
        &recorder,
        &manager,
        &deliver_effect(LEAD, W1, "run the tests"),
    )
    .await
    .expect("apply");

    assert_eq!(outcome, EffectOutcome::Applied, "投递之后回复就是事实");
    assert_eq!(
        recorder.calls(),
        vec![format!("deliver:{W1}:[team] {LEAD}: run the tests")],
        "执行层只该收到最终文本（发送者已在决定层拼进正文）"
    );
}

/// 正文**逐字**保留：前后空白与多行都不被加工（`trim()` 会让粘贴的代码块变形）。
#[tokio::test]
async fn the_delivered_body_is_verbatim() {
    let recorder = Recorder::new();
    let manager = seeded_manager();
    let body = "\n  line1\n\tline2  \n";
    apply_effect(
        &rt(),
        &recorder,
        &recorder,
        &manager,
        &deliver_effect(LEAD, W1, body),
    )
    .await
    .expect("apply");

    assert_eq!(
        recorder.calls(),
        vec![format!("deliver:{W1}:[team] {LEAD}: {body}")]
    );
}

/// 起进程失败时错误里**必须带着 `member_id`** —— 否则队长既查不到也清不掉那个成员。
#[tokio::test]
async fn a_failed_spawn_keeps_the_member_id_in_the_error() {
    let recorder = Recorder {
        spawn_error: Some("pty refused"),
        ..Recorder::new()
    };
    let manager = seeded_manager();
    let err = apply_effect(
        &rt(),
        &recorder,
        &recorder,
        &manager,
        &start_member_effect(W1),
    )
    .await
    .expect_err("spawn 失败必须上抛");

    assert!(matches!(err, AppError::Terminal(_)), "{err:?}");
    let message = err.to_string();
    assert!(message.contains(W1), "错误必须点名成员：{message}");
    assert!(
        message.contains("team_status"),
        "必须告诉队长怎么查：{message}"
    );
    assert!(
        message.contains("pty refused"),
        "原始原因不得被吞：{message}"
    );
}

/// 关单个成员：**先关进程**（执行者被调用）→ 再归档（`Offline` + 凭证作废 + 任务回 pending）。
///
/// 保护的不变量：`reclaim_count` **不动**（手动关队不是任务失败）。若这里 +1，
/// 「反复失败」这个指标就把人的决定算成了成员的无能 —— 四轮之后任务会被冻结。
#[tokio::test]
async fn closing_a_member_closes_the_process_then_archives_it() {
    let recorder = Recorder::new();
    let manager = seeded_manager();
    claimed_task(&manager, "t1", W1);

    let outcome = apply_effect(&rt(), &recorder, &recorder, &manager, &closed_member(W1))
        .await
        .expect("close");

    // 顺序：进程先关，凭证表后刷新（`close:*` 在 `refresh` 之前）。
    assert_eq!(
        recorder.calls(),
        vec![format!("close:{W1}"), "refresh".to_owned()],
        "先关进程、再让门忘掉那把钥匙"
    );

    let member = manager.member(W1).expect("member");
    assert_eq!(member.state, MemberState::Offline, "关闭成功后必须归档");
    assert!(
        member.token_hash.is_empty(),
        "凭证必须立即作废（空 hash 会让身份表跳过它）"
    );
    assert!(
        member.sealed_at.is_some(),
        "归档必须写下封存时刻（否则面板分不清「跑到一半退了」与「用户关掉了」）\
         —— 只判非空：这个字段的可读者只关心「用户封存过没有」，不读它的绝对值"
    );

    let task = manager.task(&TaskRef::new(TEAM, "t1")).expect("task");
    assert_eq!(task.state, TeamTaskState::Pending, "在飞任务必须回到板上");
    assert_eq!(task.owner, None);
    assert_eq!(task.claimed_at, None);
    assert_eq!(
        task.reclaim_count, 2,
        "手动关队不是失败：reclaim_count 不得 +1"
    );

    // 结果是**执行之后**的事实。
    let closed = closed_outcome(outcome);
    assert_eq!(closed.members_closed, vec![W1.to_owned()]);
    assert!(closed.members_failed.is_empty());
    assert_eq!(closed.team_state, TeamState::Open, "关一个成员不改团队状态");
    assert!(
        closed
            .notes
            .contains(&"a note from the decision layer".to_owned()),
        "决定层给的 notes 必须原样带回：{:?}",
        closed.notes
    );
}

/// **顺序判据**：关不掉进程的成员**不得**被归档。
///
/// 变异验证：把「先关进程、再归档」换成「先归档」时本用例变红（成员已 `Offline`，
/// 而进程还活着 —— 那正是「域以为它消失了、会话还在收发」的成因）。
#[tokio::test]
async fn a_member_whose_process_survives_is_not_archived() {
    let recorder = Recorder {
        close_error: Some("pty refused to die"),
        ..Recorder::new()
    };
    let manager = seeded_manager();
    claimed_task(&manager, "t1", W1);

    let err = apply_effect(&rt(), &recorder, &recorder, &manager, &closed_member(W1))
        .await
        .expect_err("关不掉必须报错");

    assert!(matches!(err, AppError::Terminal(_)), "{err:?}");
    let message = err.to_string();
    assert!(message.contains(W1), "错误必须点名关不掉的成员：{message}");
    assert!(
        message.contains("pty refused to die"),
        "原始原因不得被吞：{message}"
    );
    assert!(
        message.contains("retried"),
        "必须告诉队长重试有用：{message}"
    );

    let member = manager.member(W1).expect("member");
    assert_ne!(member.state, MemberState::Offline, "进程还活着就不能归档");
    assert!(!member.token_hash.is_empty(), "关不掉就不该作废凭证");
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).expect("task").state,
        TeamTaskState::Claimed,
        "在飞任务不能被释放（成员还在干活）"
    );
    // 什么都没作废 ⇒ 不需要（也不该）重建身份表。
    assert!(
        recorder.calls().iter().all(|call| call != "refresh"),
        "没有凭证被撤时不该刷新门：{:?}",
        recorder.calls()
    );
}

/// 整队关闭：全部关掉之后才落终态 —— `sealed` + `sealed_at` + 全队 `Offline`。
#[tokio::test]
async fn closing_the_whole_team_seals_it_only_when_every_member_closed() {
    let recorder = Recorder::new();
    let manager = seeded_manager();
    let targets = begin_close(&manager);
    assert_eq!(targets, vec![W1.to_owned(), W2.to_owned()]);

    let outcome = apply_effect(
        &rt(),
        &recorder,
        &recorder,
        &manager,
        &closed_team(&[W1, W2]),
    )
    .await
    .expect("close");

    assert_eq!(
        recorder.calls(),
        vec![
            format!("close:{W1}"),
            format!("close:{W2}"),
            "refresh".to_owned()
        ],
        "每个成员一次关闭，最后一次凭证刷新"
    );

    let team = manager.team(TEAM).expect("team");
    assert_eq!(team.state, TeamState::Sealed);
    assert!(team.sealed_at.is_some(), "终态必须写 sealed_at");
    for member_id in [LEAD, W1, W2] {
        let member = manager.member(member_id).expect("member");
        assert_eq!(
            member.state,
            MemberState::Offline,
            "{member_id} 必须随团队归档"
        );
        assert!(
            member.sealed_at.is_some(),
            "{member_id} 归档后必须留下封存时刻"
        );
        assert!(member.token_hash.is_empty(), "{member_id} 凭证必须作废");
    }

    let closed = closed_outcome(outcome);
    assert_eq!(closed.members_closed, vec![W1.to_owned(), W2.to_owned()]);
    assert_eq!(
        closed.team_state,
        TeamState::Sealed,
        "结果说的必须是执行之后的真相"
    );
}

/// **关闭的后置条件是一条不可分割的动作**：seal 失败**不得**跳过凭证作废。
///
/// # 靶子（本用例钉住的那个 bug）
///
/// 旧形状是 `finish_team_close(...)??` 在 `credentials.refresh()` **之前**：任一 `?` 提前
/// 返回 ⇒ 已经归档的成员 `token_hash` 已在库里清空，**但门还认那把钥匙** ⇒ 一个「已关闭」
/// 的成员旧 token 照样能调工具（含 `team_close`）。
///
/// # 怎么让 seal 失败
///
/// `finish_team_close` 对 `Active` 团队报 `Conflict`（它要求先进入 `closing`）。这里直接
/// 构造一个「没走过 `begin_team_close` 的计划」把团队留在 `Active` —— 这正是生产里
/// 「计划与执行之间状态被改过」的那一类冲突。
#[tokio::test]
async fn a_failed_seal_still_revokes_the_credentials() {
    let credentials = Recorder::new();
    let executor = Recorder::new();
    let manager = seeded_manager();
    // 反证：成员此刻确实带着凭证（否则下面的「已清空」不成判据）。
    assert!(!manager.member(W1).expect("w1").token_hash.is_empty());

    let plan = ClosePlan {
        team_id: TEAM.to_owned(),
        member_id: None,
        targets: vec![W1.to_owned(), W2.to_owned()],
        team_state: TeamState::Closing,
        notes: Vec::new(),
    };
    let err = apply_effect(
        &rt(),
        &credentials,
        &executor,
        &manager,
        &Effect::Close(plan),
    )
    .await
    .expect_err("seal 失败必须报错");

    // 判据一：凭证刷新**不能**被 seal 的失败跳过。
    assert_eq!(
        credentials.calls(),
        vec!["refresh".to_owned()],
        "只要有一个成员的凭证被作废，门就必须重建 —— 不管 seal 成没成功"
    );
    // 判据二：库里的 hash 已经清空（重建之后旧 token 再也进不来）。
    for id in [W1, W2] {
        let member = manager.member(id).expect("member");
        assert_eq!(member.state, MemberState::Offline, "{id} 已归档");
        assert!(member.token_hash.is_empty(), "{id} 的凭证必须已作废");
    }
    // 判据三：状态没有被伪造成 `closed`（seal 真的失败了）。
    assert_eq!(manager.team(TEAM).expect("team").state, TeamState::Open);

    let message = err.to_string();
    assert!(message.contains(W1), "错误必须点名已归档的成员：{message}");
    assert!(
        message.contains("credentials were revoked"),
        "错误必须诚实说明凭证已经撤了：{message}"
    );
    assert!(
        message.contains("not `closed` yet"),
        "错误必须说明团队还没 sealed：{message}"
    );
}

/// 一个成员关不掉时：其它成员照关、队停在 `closing`、错误里点名它。
///
/// 停在哪里是一条状态事实（可查询、可重试），而不是「什么都没发生」。
#[tokio::test]
async fn a_partially_closed_team_stays_closing() {
    // 只让 W2 关不掉：`close_error` 是全局开关，所以这里用一个先成功后失败的假体。
    struct Flaky {
        inner: Recorder,
    }

    #[async_trait::async_trait]
    impl MemberExecutor for Flaky {
        async fn spawn(
            &self,
            member_id: &str,
            token: &str,
            resume_argv: Option<Vec<String>>,
        ) -> Result<String, AppError> {
            self.inner.spawn(member_id, token, resume_argv).await
        }

        async fn deliver(&self, member_id: &str, message: &str) -> Result<(), AppError> {
            self.inner.deliver(member_id, message).await
        }

        async fn close(&self, member_id: &str) -> Result<(), AppError> {
            if member_id == W2 {
                self.inner.record(format!("close:{member_id}"));
                return Err(AppError::Terminal(
                    "pty is gone but will not confirm".into(),
                ));
            }
            self.inner.close(member_id).await
        }
    }

    let credentials = Recorder::new();
    let executor = Flaky {
        inner: Recorder::new(),
    };
    let manager = seeded_manager();
    begin_close(&manager);

    let err = apply_effect(
        &rt(),
        &credentials,
        &executor,
        &manager,
        &closed_team(&[W1, W2]),
    )
    .await
    .expect_err("有成员关不掉就必须报错");

    let message = err.to_string();
    assert!(message.contains(W2), "错误必须点名关不掉的成员：{message}");
    assert!(message.contains("closing"), "必须说明团队停在哪：{message}");

    let team = manager.team(TEAM).expect("team");
    assert_eq!(team.state, TeamState::Closing, "有失败就停在 closing");
    assert!(team.sealed_at.is_none(), "没关干净就不能写 sealed_at");
    assert_eq!(
        manager.member(W1).expect("member").state,
        MemberState::Offline,
        "其它成员必须已经关掉（不能被一个坏成员卡死）"
    );
    assert_ne!(
        manager.member(W2).expect("member").state,
        MemberState::Offline,
        "关不掉的成员不能归档"
    );
    // 已关掉的成员凭证仍然要失效（失败路径上也不许留着能用的钥匙）。
    assert_eq!(
        credentials.calls(),
        vec!["refresh".to_owned()],
        "凭证刷新必须在失败判断之前"
    );
}

/// 关闭**不删**工作树，并在诚实面里逐条点名（P4 / R3.7：不静默删除）。
///
/// 这条钉住一个保守取舍：删除需要「这棵树是团队建的」这个事实，今天没有列可查 ——
/// 猜着删等于把用户自己 `git worktree add` 出来的树一起删掉。所以关闭一律保留，
/// 但必须**说**出来（`kept for manual review`）。
#[tokio::test]
async fn closing_keeps_member_worktrees_and_names_them() {
    let manager = seeded_manager();
    let tmp = tempdir();
    let wt = tmp.path().join("member-wt");
    std::fs::create_dir(&wt).expect("mkdir worktree");

    let team = manager.team(TEAM).expect("team");
    let members = vec![TeamMember {
        workspace: Workspace::Worktree { path: wt.clone() },
        ..fixture_member(W1, TEAM)
    }];
    let notes = close_notes(&manager, true, true, &members, &team);

    let named: Vec<&String> = notes
        .iter()
        .filter(|note| note.contains("worktree kept for manual review"))
        .collect();
    assert_eq!(named.len(), 1, "每个工作树恰好一条：{:?}", notes);
    assert!(named[0].contains(&wt.display().to_string()), "{}", named[0]);
    assert!(wt.is_dir(), "关闭不得删除工作树");
}

/// 关闭的诚实面里必须有一条「进程是**异步**退出的」。
///
/// 反例：`notes` 写成「进程已关」—— 归档与撤凭证可能先于进程消失（PTY 的收尾在另一个
/// 线程），那句话就是撒谎。判据只看这一条 note **存在且只有一条**（重复的诚实面等于噪声，
/// 队长会以为发生了两件事）。
#[tokio::test]
async fn the_close_notes_say_processes_exit_asynchronously() {
    let manager = seeded_manager();
    let plan = crate::agent::team::execution::plan_close(
        &manager,
        TEAM,
        Some(W1),
        true,
        crate::common::utils::time::now_millis(),
    )
    .expect("plan");

    let async_notes: Vec<&String> = plan
        .notes
        .iter()
        .filter(|note| note.contains("exit asynchronously"))
        .collect();
    assert_eq!(async_notes.len(), 1, "{:?}", plan.notes);
    assert!(
        !plan
            .notes
            .iter()
            .any(|note| note.contains("process is closed")),
        "不得声称进程已经关掉：{:?}",
        plan.notes
    );
    // `graceful` 那条仍然在，而且说的是「请求 kill」而不是「已经关掉」。
    let graceful = plan
        .notes
        .iter()
        .find(|note| note.contains("graceful shutdown"))
        .expect("graceful 的诚实面必须还在");
    assert!(graceful.contains("asks the terminal to kill"), "{graceful}");
}
