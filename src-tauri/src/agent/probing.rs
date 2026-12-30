//! CLI 能力探测：仅当 `--help` 声明某 flag 时才把它注入 agent 配置。
//!
//! # 为什么需要探测
//!
//! opencode 2.x 的 `--standalone` 让 TUI 用私有 server（继承 PTY 的 `NEEKO_SESSION_ID`），
//! 是 hook 归属修复（路径 A）的关键；但旧版 opencode 没有这个 flag，直接注入会让启动失败
//! （R8 退化契约）。因此启动期跑一次 `<command> --help`，仅在输出确实列出该 flag 时才注入。
//!
//! # 数据驱动
//!
//! 所有「哪个 agent 需要探测、探测参数是什么、探测通过后注入哪些 flag」都集中在
//! [`HELP_GATED_FLAGS`] 数据表里。通用逻辑（本模块的探测/注入函数、`AgentManager`）
//! 不出现具体 agent id 分支 —— 新增一个需要 help 门控的 agent 只加表项。
//!
//! # 非阻塞与降级
//!
//! - 探测由命令层 / 启动预热在 `AgentManager` 的 `OnceCell` 上完成，每个进程只跑一次；
//! - 探测结果**不落盘**（避免升级 opencode 后陈旧：升级后重启即重新探测）；
//! - 调用方拿不到 help 输出（spawn 失败 / 非零退出 / 空输出 / 超时）一律视为「不支持」，
//!   不报错、不阻塞界面。

use std::collections::HashMap;
use std::future::Future;
use std::time::Duration;

use futures::future::join_all;
use tokio::sync::OnceCell;

use crate::common::agent::types::AgentConfig;
use crate::common::executor::factory::ExecTarget;

/// 单次 help 探测的预算：`--help` 正常毫秒级返回；超时按「不支持」处理，避免拖慢启动。
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// 一条 help 门控声明：`agent_id` 的命令以 `probe_args` 执行后，输出中出现的 `flags`
/// 才允许注入该 agent 的启动配置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HelpGatedFlags {
    /// 内置 agent id（必须存在于 `agent::builtin::default_configs()`）。
    pub agent_id: &'static str,
    /// 探测参数（如 `["--help"]`）。
    pub probe_args: &'static [&'static str],
    /// 仅当 help 输出列出时才注入的 flag（如 `["--standalone"]`）。
    pub flags: &'static [&'static str],
}

/// 需要 help 探测的 agent 数据表（单一事实源）。
pub const HELP_GATED_FLAGS: &[HelpGatedFlags] = &[HelpGatedFlags {
    agent_id: "opencode",
    probe_args: &["--help"],
    flags: &["--standalone"],
}];

/// 按 `agent_id` 查数据表（唯一查表点）。
///
/// 表只有个位数行，线性查找比维护一份 `HashMap` 更诚实（后者要多一个类型与一次初始化，
/// 却换不来可测的差异）；将来表真的变大再换，判据不变。
#[must_use]
pub fn spec_for(agent_id: &str) -> Option<&'static HelpGatedFlags> {
    HELP_GATED_FLAGS
        .iter()
        .find(|spec| spec.agent_id == agent_id)
}

/// 一次具体的探测请求：对哪个配置的哪个可执行文件跑什么参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeRequest {
    /// 数据表里的 agent id（用于把探测结果对回配置）。
    pub agent_id: String,
    /// 最终配置的 `command`（用户覆盖可能改变路径，探测跟随实际要启动的命令）。
    pub command: String,
    /// 探测参数（来自 [`HELP_GATED_FLAGS`]）。
    pub args: Vec<String>,
}

/// 探测结果：每个 agent 被 help 输出确认支持的 flag 集合。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProbeResults {
    supported: HashMap<String, Vec<String>>,
}

impl ProbeResults {
    fn insert(&mut self, agent_id: &str, flag: &str) {
        let flags = self.supported.entry(agent_id.to_string()).or_default();
        if !flags.iter().any(|existing| existing == flag) {
            flags.push(flag.to_string());
        }
    }

    /// `agent_id` 的 help 输出是否确认支持 `flag`。
    #[must_use]
    pub fn supports(&self, agent_id: &str, flag: &str) -> bool {
        self.supported
            .get(agent_id)
            .is_some_and(|flags| flags.iter().any(|existing| existing == flag))
    }
}

/// 进程级 help 门控探测缓存：`OnceCell` + 结果重放。
///
/// 从 `AgentManager` 里分出来的理由：manager 的职责是**配置注册表**，而「探测一次、
/// 缓存、重放」是探测主题自己的生命周期 —— 两者的变化理由不同（配置增删 vs 能力探测）。
///
/// 用 `Arc` 持有：命令层在 `std::sync::Mutex<AgentManager>` 后读取时必须把句柄克隆出锁、
/// 释放锁后再 `await` —— 持 `MutexGuard` 跨 `await` 会阻塞其他命令且可能死锁。
pub struct FlagProbeCache {
    cell: OnceCell<ProbeResults>,
}

impl Default for FlagProbeCache {
    fn default() -> Self {
        Self::new()
    }
}

impl FlagProbeCache {
    /// 新建一个空缓存（首次 `ensure` 时才真正探测）。
    #[must_use]
    pub fn new() -> Self {
        Self {
            cell: OnceCell::new(),
        }
    }

    /// 确保探测完成（每个缓存实例只跑一次），返回缓存结果。
    ///
    /// `requests` / `probe` 只在**首次**调用时被消费（`get_or_init` 语义）；重复调用的
    /// 实参被丢弃 —— 与「进程级一次」的契约一致。
    pub async fn ensure<F, Fut>(&self, requests: Vec<ProbeRequest>, probe: F) -> &ProbeResults
    where
        F: Fn(ProbeRequest) -> Fut,
        Fut: Future<Output = Option<String>>,
    {
        self.cell.get_or_init(|| probe_with(requests, probe)).await
    }

    /// 已完成的探测结果（未完成 → `None`）。
    #[must_use]
    pub fn get(&self) -> Option<&ProbeResults> {
        self.cell.get()
    }
}

/// 按 [`HELP_GATED_FLAGS`] 与当前配置生成探测请求列表。
///
/// 命令为空（无 CLI 能力）的 agent 跳过；非数据表声明的 agent 不发请求。
#[must_use]
pub fn probe_requests(agents: &[AgentConfig]) -> Vec<ProbeRequest> {
    HELP_GATED_FLAGS
        .iter()
        .filter_map(|spec| {
            let agent = agents.iter().find(|agent| {
                agent.id.as_str() == spec.agent_id && !agent.command.trim().is_empty()
            })?;
            Some(ProbeRequest {
                agent_id: spec.agent_id.to_string(),
                command: agent.command.clone(),
                args: spec
                    .probe_args
                    .iter()
                    .map(|arg| (*arg).to_string())
                    .collect(),
            })
        })
        .collect()
}

/// 把探测结果注入单个配置（幂等；只前置注入、保留既有参数顺序）。
///
/// 只处理 [`AgentConfig::args`] 与 [`AgentConfig::interactive_prompt_args`]：
/// 后者为 `None` 时保持 `None`（不凭空创建一种原本不存在的能力形态）。
pub fn apply_probe_results(config: &mut AgentConfig, results: &ProbeResults) {
    let Some(spec) = spec_for(config.id.as_str()) else {
        return;
    };
    for flag in spec.flags {
        if !results.supports(&config.id, flag) {
            continue;
        }
        prepend_once(&mut config.args, flag);
        if let Some(interactive) = config.interactive_prompt_args.as_mut() {
            prepend_once(interactive, flag);
        }
    }
}

/// 探测执行（可注入闭包 + 显式超时预算）：单测用它验证超时不阻塞、纯内存不碰进程。
///
/// 闭包返回 `None` 代表失败 / 超时 / 空输出（一律不支持）；返回 `Some(help)` 时按
/// 完整 flag token 匹配（避免子串误判，例如将来出现 `--standalone-x`）。
///
/// 各请求**并发**执行、各自计时：N 个 agent 的总耗时是 max(单次预算) 而不是 N 倍
/// （表目前只有 1 行，但「新增 agent 不改变启动预算」这条不该靠巧合成立）。
pub async fn probe_with_timeout<F, Fut>(
    requests: Vec<ProbeRequest>,
    timeout: Duration,
    probe: F,
) -> ProbeResults
where
    F: Fn(ProbeRequest) -> Fut,
    Fut: Future<Output = Option<String>>,
{
    let probe = &probe;
    let probes = requests.into_iter().filter_map(|request| {
        let spec = spec_for(request.agent_id.as_str())?;
        Some(async move {
            let help = tokio::time::timeout(timeout, probe(request))
                .await
                .ok()
                .flatten();
            (spec, help)
        })
    });

    let mut results = ProbeResults::default();
    for (spec, help) in join_all(probes).await {
        let Some(help) = help else {
            continue;
        };
        if help.trim().is_empty() {
            continue;
        }
        for flag in spec.flags {
            if help_lists_flag(&help, flag) {
                results.insert(spec.agent_id, flag);
            }
        }
    }
    results
}

/// 使用生产超时预算执行探测（[`PROBE_TIMEOUT`]）。
pub async fn probe_with<F, Fut>(requests: Vec<ProbeRequest>, probe: F) -> ProbeResults
where
    F: Fn(ProbeRequest) -> Fut,
    Fut: Future<Output = Option<String>>,
{
    probe_with_timeout(requests, PROBE_TIMEOUT, probe).await
}

/// 生产探测器：走统一命令执行接口（红线 1）跑 `<command> <probe_args>`，只读成功输出。
///
/// spawn 失败 / 非零退出 / 空 stdout 都返回 `None`（不支持）。不拼 shell（红线 2），
/// 不阻塞（调用方在 tokio 任务中 await）。
pub async fn run_help_probe(request: ProbeRequest) -> Option<String> {
    let args: Vec<&str> = request.args.iter().map(String::as_str).collect();
    match crate::core::exec::collect(&ExecTarget::Local, &request.command, &args, None).await {
        Ok(output) if output.exit_code == 0 => {
            let text = String::from_utf8_lossy(&output.stdout);
            if text.trim().is_empty() {
                None
            } else {
                Some(text.into_owned())
            }
        }
        Ok(_) => None,
        Err(err) => {
            log::debug!(
                "[agent] flag probe `{} {}` failed: {err}",
                request.command,
                request.args.join(" ")
            );
            None
        }
    }
}

/// 将 `flag` 插入参数表首位（已存在则不重复插入）。
fn prepend_once(args: &mut Vec<String>, flag: &str) {
    if !args.iter().any(|existing| existing == flag) {
        args.insert(0, flag.to_string());
    }
}

/// help 文本中是否出现完整的 `flag` token（两侧须是空白 / 括号 / 逗号等分隔符）。
fn help_lists_flag(help: &str, flag: &str) -> bool {
    help.match_indices(flag).any(|(index, _)| {
        let before = help[..index].chars().next_back();
        let after = help[index + flag.len()..].chars().next();
        let before_ok =
            before.is_none_or(|c| c.is_whitespace() || matches!(c, '(' | '[' | ',' | '"' | '\''));
        let after_ok = after
            .is_none_or(|c| c.is_whitespace() || matches!(c, ',' | ')' | ']' | '=' | '"' | '\''));
        before_ok && after_ok
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::builtin::default_configs;

    /// 数据表契约：声明的 agent 必须是内置 id；探测参数与 flag 非空且是长参数形态。
    #[test]
    fn help_gated_flags_reference_builtin_agents_and_non_empty_probe() {
        let builtin_ids: Vec<String> = default_configs().into_iter().map(|a| a.id).collect();
        assert!(
            !HELP_GATED_FLAGS.is_empty(),
            "至少 opencode 的 --standalone 需要 help 门控"
        );
        for spec in HELP_GATED_FLAGS {
            assert!(
                builtin_ids.iter().any(|id| id == spec.agent_id),
                "数据表 agent_id {:?} 必须是内置 config",
                spec.agent_id
            );
            assert!(
                !spec.probe_args.is_empty(),
                "{} 必须声明探测参数",
                spec.agent_id
            );
            assert!(
                !spec.flags.is_empty(),
                "{} 必须声明待注入 flag",
                spec.agent_id
            );
            assert!(
                spec.flags.iter().all(|flag| flag.starts_with("--")),
                "{} 的 flag 应是长参数形态",
                spec.agent_id
            );
        }
        let opencode = HELP_GATED_FLAGS
            .iter()
            .find(|spec| spec.agent_id == "opencode")
            .expect("opencode entry");
        assert!(opencode.flags.contains(&"--standalone"));
        assert!(opencode.probe_args.contains(&"--help"));
    }

    /// 探测请求跟随最终配置的命令（用户覆盖路径也生效）；命令为空时不发请求。
    #[test]
    fn probe_requests_follow_configured_command_and_skip_empty_command() {
        let mut agents = default_configs();
        assert_eq!(probe_requests(&agents).len(), HELP_GATED_FLAGS.len());

        agents
            .iter_mut()
            .find(|a| a.id == "opencode")
            .expect("opencode")
            .command = "my-opencode".into();
        let requests = probe_requests(&agents);
        let request = requests
            .iter()
            .find(|r| r.agent_id == "opencode")
            .expect("opencode request");
        assert_eq!(request.command, "my-opencode");
        assert_eq!(request.args, vec!["--help"]);

        agents
            .iter_mut()
            .find(|a| a.id == "opencode")
            .expect("opencode")
            .command = "   ".into();
        assert!(
            probe_requests(&agents)
                .iter()
                .all(|r| r.agent_id != "opencode"),
            "空命令不应触发探测"
        );
    }

    /// 探测挂起超时 ⇒ 视为不支持（不注入、不报错、不阻塞）。
    #[tokio::test(start_paused = true)]
    async fn probe_with_timeout_treats_hanging_probe_as_unsupported() {
        let agents = default_configs();
        let requests = probe_requests(&agents);
        let results = probe_with_timeout(requests, Duration::from_millis(20), |_| {
            std::future::pending::<Option<String>>()
        })
        .await;

        let mut opencode = agents
            .into_iter()
            .find(|a| a.id == "opencode")
            .expect("opencode");
        apply_probe_results(&mut opencode, &results);
        assert!(opencode.args.is_empty(), "超时不得注入");
        assert!(!results.supports("opencode", "--standalone"));
    }

    /// flag 必须按完整 token 匹配：子串/前缀相似的 flag 不得误判为支持。
    #[tokio::test]
    async fn probe_matches_complete_flag_tokens_only() {
        let agents = default_configs();
        for (help, expected) in [
            ("  --standalone  Run with a private server", true),
            ("(--standalone)", true),
            ("  --standalone-extra  not the flag", false),
            ("  --standalone-mode", false),
            ("  standalone  missing dashes", false),
        ] {
            let requests = probe_requests(&agents);
            let results = probe_with_timeout(requests, Duration::from_millis(50), move |_| {
                let help = help.to_string();
                async move { Some(help) }
            })
            .await;
            assert_eq!(
                results.supports("opencode", "--standalone"),
                expected,
                "help={help:?}"
            );
        }
    }

    /// 多个探测请求**并发**执行：总耗时是单次预算，而不是 N 倍。
    ///
    /// 用 `start_paused` 的虚拟时钟：串行会是 120ms，并发是 60ms。表目前只有 1 行，
    /// 但「新增 agent 不改变启动预算」这条不该靠巧合成立。
    #[tokio::test(start_paused = true)]
    async fn probes_run_concurrently_not_sequentially() {
        let agents = default_configs();
        let mut requests = probe_requests(&agents);
        // 复制一份同 agent 的请求，制造两个请求（数据表按 agent_id 查，两个都命中）。
        requests.push(requests[0].clone());

        let started = tokio::time::Instant::now();
        let results = probe_with_timeout(requests, Duration::from_millis(100), |_| async {
            // @wall-clock-ok start_paused 虚拟时钟下的并发预算（不是真实等待）
            tokio::time::sleep(Duration::from_millis(60)).await;
            Some("--standalone".to_string())
        })
        .await;
        let elapsed = started.elapsed();

        assert!(results.supports("opencode", "--standalone"));
        assert!(
            elapsed < Duration::from_millis(100),
            "两个 60ms 探测必须并发（串行会是 120ms），实际 {elapsed:?}"
        );
    }
}
