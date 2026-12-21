//! Agent registry and installation-check logic.

use crate::agent::probing::{self, ProbeRequest, ProbeResults};
use crate::common::agent::types::AgentConfig;
use crate::common::executor::factory::ExecTarget;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

/// Registry of AI agent configurations.
///
/// 数据源为 [`crate::agent::builtin::default_configs`]（内置 11 个）+ 用户自定义。
/// 内置 agent 支持**覆盖**：`add_agent` 对内置 id 原位替换（不产生重复条目），
/// `remove_agent` 对内置 id 恢复出厂值（清除覆盖）；用户自定义走追加/去重。
pub struct AgentManager {
    agents: Vec<AgentConfig>,
    /// 被用户覆盖过的内置 agent id。
    ///
    /// 为什么是独立字段而不是「比较当前值 vs 出厂值」：出厂定义会随版本升级变化，
    /// 值相等与否不能回答「用户有没有动过它」—— 用户恰好改回原值也算动过，
    /// 而升级后默认值变了则会让一次真实覆盖静默消失。
    ///
    /// 这个信息**只存后端**：前端曾经为它保管 `AppConfig.agentOverrides` 键集合，
    /// 于是又多了一份需要同步的真相。
    overridden: std::collections::HashSet<String>,
    /// help 门控 flag 探测结果缓存（进程生命周期内只探测一次，不落盘）。
    ///
    /// 缓存本体是 [`probing::FlagProbeCache`]（探测主题自己的生命周期）；用 `Arc`
    /// 持有是因为命令层在 `std::sync::Mutex` 后读取 `AgentManager`，必须把句柄克隆出锁、
    /// 释放锁后再 `await` 探测 —— 持 `std::sync::MutexGuard` 跨 `await` 会阻塞其他命令
    /// 且可能死锁。
    flag_probe: Arc<probing::FlagProbeCache>,
}

impl Default for AgentManager {
    /// Create a default `AgentManager` with built-in agents.
    fn default() -> Self {
        Self::new()
    }
}

impl AgentManager {
    /// Create a new `AgentManager` with the default built-in agents.
    #[must_use]
    pub fn new() -> Self {
        Self {
            agents: crate::agent::builtin::default_configs(),
            overridden: std::collections::HashSet::new(),
            flag_probe: Arc::new(probing::FlagProbeCache::new()),
        }
    }

    /// 启动时恢复内置 agent 的用户覆盖（config.json `agentOverrides`）。
    ///
    /// 覆盖值原位替换对应 builtin 元素；未知 id 忽略（防御）。覆盖不改变
    /// agent 的内置身份（`is_builtin` 恒保持 true，防止前端列表过滤丢失）。
    ///
    /// # `chat` 是出厂事实，不可被覆盖层改写
    ///
    /// 覆盖层是用户编辑时的**整份快照**（`AgentConfig` 多数字段非 `Option`，
    /// 序列化后丢失 presence）。所以旧快照里必然躺着当时那份 `chat` ——
    /// 如果让它生效，出厂定义的任何后续修正都会被永久挡回（spec §10.5d 事故：
    /// Pi 的 `--list-models` 就是这样被旧快照复活的）。
    ///
    /// 因此这里强制 `applied.chat = factory_chat`。用户的真实诉求「用不用它」
    /// 由 `chat_enabled`（纯偏好字段）承载，那个字段照旧取覆盖层的值。
    ///
    /// **幂等**：`factory_chat` 取自当前 `slot`，而 `slot.chat` 每次都被还原成
    /// 出厂值，所以连续调用两次结果相同。
    pub fn restore_overrides(&mut self, overrides: &HashMap<String, AgentConfig>) {
        for (id, cfg) in overrides {
            if let Some(slot) = self.agents.iter_mut().find(|a| a.id == *id && a.is_builtin) {
                let factory_chat = slot.chat.clone();
                let mut applied = cfg.clone();
                applied.is_builtin = true;
                applied.chat = factory_chat;
                *slot = applied;
                self.overridden.insert(id.clone());
            }
        }
        self.apply_cached_probe();
    }

    /// 是否为内置 agent id。
    #[must_use]
    pub fn is_builtin_id(&self, agent_id: &str) -> bool {
        self.agents.iter().any(|a| a.id == agent_id && a.is_builtin)
    }

    /// Return all registered agents —— **带上覆盖标记的视图**。
    ///
    /// `is_overridden` 是派生值，只在这里填：它是「谁说真相」的一部分，不该由
    /// 前端保管键集合，也不该由调用方各自补。
    #[must_use]
    pub fn get_agents(&self) -> Vec<AgentConfig> {
        self.agents
            .iter()
            .map(|a| {
                let mut out = a.clone();
                out.is_overridden = self.overridden.contains(&a.id);
                out
            })
            .collect()
    }

    /// Get an agent by ID.
    #[must_use]
    pub fn get_agent(&self, agent_id: &str) -> Option<&AgentConfig> {
        self.agents.iter().find(|a| a.id == agent_id)
    }

    /// 将探测结果应用到当前配置快照（幂等）。
    ///
    /// 通用逻辑不认具体 agent id：注入规则来自 [`probing::HELP_GATED_FLAGS`] 数据表。
    pub fn apply_probed_flags_with(&mut self, results: &ProbeResults) {
        for agent in &mut self.agents {
            probing::apply_probe_results(agent, results);
        }
    }

    /// 用注入探测器确保 help 门控 flag 探测已完成（每个 manager 只探测一次），
    /// 并把结果应用到当前配置。
    ///
    /// 生产路径见 [`Self::ensure_probed_flags`]；本函数供单测注入闭包（不执行真实二进制）。
    pub async fn ensure_probed_flags_with<F, Fut>(&mut self, probe: F)
    where
        F: Fn(ProbeRequest) -> Fut,
        Fut: Future<Output = Option<String>>,
    {
        let requests = probing::probe_requests(&self.agents);
        let cache = Arc::clone(&self.flag_probe);
        cache.ensure(requests, probe).await;
        self.apply_cached_probe();
    }

    /// 生产入口：在共享 `Mutex<AgentManager>` 上确保探测已完成并应用结果。
    ///
    /// 锁只用于取探测输入与写回结果，**不跨 `await` 持有**。探测失败 / 超时 / 旧版 CLI
    /// 一律降级为「不支持」（不返回错误）；只有锁中毒沿用命令层既有错误口径。
    pub async fn ensure_probed_flags(
        manager: &std::sync::Mutex<Self>,
    ) -> Result<(), crate::common::error::AppError> {
        let cache = {
            let guard = manager
                .lock()
                .map_err(crate::common::error::AppError::from)?;
            Arc::clone(&guard.flag_probe)
        };
        // 已完成 ⇒ 直接返回：不重建探测请求（`list_agents` / `get_agent` 每次调用都走这里）。
        // 配置变更时 `add_agent` / `remove_agent` / `restore_overrides` 自己重放缓存。
        if cache.get().is_some() {
            return Ok(());
        }
        let requests = {
            let guard = manager
                .lock()
                .map_err(crate::common::error::AppError::from)?;
            probing::probe_requests(&guard.agents)
        };
        cache.ensure(requests, probing::run_help_probe).await;
        // 结果应用（幂等）：配置可能在探测期间被覆盖 / 复位，重放一次缓存结果。
        manager
            .lock()
            .map_err(crate::common::error::AppError::from)?
            .apply_cached_probe();
        Ok(())
    }

    /// 配置被覆盖 / 复位后重放已缓存的探测结果（探测未完成时 no-op）。
    fn apply_cached_probe(&mut self) {
        let Some(results) = self.flag_probe.get().cloned() else {
            return;
        };
        self.apply_probed_flags_with(&results);
    }

    /// Register an agent.
    ///
    /// 内置 id → 原位替换（覆盖，不产生重复条目，`is_builtin` 身份保留）；
    /// 自定义 id → 去重后追加，且**强制清零** `is_builtin`。
    ///
    /// 清零在**唯一入口**做，而不是每个调用方各做一遍：`is_builtin` 是「仅由后端
    /// 填写、前端绝不可写」的信任标识（`.trellis/spec/backend/type-safety.md`
    /// 「防御契约」）。所有进入 `AgentManager` 的路径（Tauri 命令 / 启动反序列化
    /// 持久化文件 / 未来的新入口）都经本函数，伪造值在此被统一消解。
    pub fn add_agent(&mut self, mut agent: AgentConfig) {
        let slot_id = agent.id.clone();
        if let Some(slot) = self
            .agents
            .iter_mut()
            .find(|a| a.id == agent.id && a.is_builtin)
        {
            agent.is_builtin = true;
            *slot = agent;
            self.overridden.insert(slot_id);
            self.apply_cached_probe();
            return;
        }
        agent.is_builtin = false;
        self.agents.retain(|a| a.id != agent.id);
        self.agents.push(agent);
        self.apply_cached_probe();
    }

    /// Unregister an agent by ID.
    ///
    /// 内置 id → 恢复出厂值（清除覆盖）；自定义 id → 移除。
    pub fn remove_agent(&mut self, agent_id: &str) {
        if self.is_builtin_id(agent_id) {
            let default = crate::agent::builtin::default_configs()
                .into_iter()
                .find(|a| a.id == agent_id);
            if let Some(d) = default {
                if let Some(slot) = self
                    .agents
                    .iter_mut()
                    .find(|a| a.id == agent_id && a.is_builtin)
                {
                    *slot = d;
                }
                self.overridden.remove(agent_id);
                self.apply_cached_probe();
                return;
            }
        }
        self.agents.retain(|a| a.id != agent_id);
        self.apply_cached_probe();
    }

    /// Resolve agent IDs to their CLI command names.
    #[must_use]
    pub fn resolve_commands(&self, agent_ids: &[String]) -> Vec<(String, Option<String>)> {
        agent_ids
            .iter()
            .map(|id| {
                let cmd = self.get_agent(id).map(|a| a.command.clone());
                (id.clone(), cmd)
            })
            .collect()
    }

    /// Check whether each agent CLI exists in the given execution target.
    pub async fn check_installed(
        commands: &[(String, Option<String>)],
        target: &ExecTarget,
    ) -> HashMap<String, bool> {
        let target = target.clone();
        Self::check_installed_with(commands, move |cmd: String| {
            let target = target.clone();
            async move { crate::core::exec::command_exists(&target, &cmd).await }
        })
        .await
    }

    /// Injectable core of [`check_installed`]: caller supplies existence check.
    ///
    /// 生产代码传入 `|cmd| command_exists(target, cmd)`，单测传入闭包返回固定值，
    pub async fn check_installed_with<F, Fut>(
        commands: &[(String, Option<String>)],
        checker: F,
    ) -> HashMap<String, bool>
    where
        F: Fn(String) -> Fut,
        Fut: Future<Output = bool>,
    {
        let mut result = HashMap::new();
        for (id, cmd) in commands {
            let installed = match cmd.as_deref() {
                Some(c) => checker(c.to_string()).await,
                None => false,
            };
            result.insert(id.clone(), installed);
        }
        result
    }

    /// 这一行**启动**的是哪个 agent（`None` = 不是任何已注册 agent 的启动命令）。
    ///
    /// # 判据是字面量，不是 shell 解析
    ///
    /// 只回答「用户提交的这一行是不是以某个 agent 的 CLI 命令开头」：
    ///
    /// 1. 取首个**可执行 token**（按空白切分）：跳过前导的 `NAME=value` 环境赋值与
    ///    一层 `sudo` / `env` 前缀；
    /// 2. 去引号后取 `file_name`（绝对 / 相对路径都成），再剥掉 Windows 的可执行后缀；
    /// 3. 与该 agent 的 `config.command` 的 basename **逐字**比较。
    ///
    /// 不做引号拼接、`$(...)`、管道、别名展开 —— 认不出就保持「这不是 agent 启动命令」，
    /// 那是今天的行为（这一行仍是纯 shell）。
    ///
    /// # 为什么后缀表不带 `#[cfg]`
    ///
    /// 「用户敲的是 `claude.exe`」是一条**字符串**判据，不是平台能力：没有平台分支，
    /// 也就不该有 `#[cfg]`（红线 10 管的是真正的平台差异，这里不是）。
    ///
    /// # 同名命令取**先注册**的那条
    ///
    /// `self.agents` 的顺序就是注册顺序（内置在前、自定义追加在后）。两个 agent 共用一个
    /// 命令时（例如用户自定义的 agent 也指向 `claude`），先注册的那条是用户更早的意图；
    /// 认错的代价只是这一行的身份错了（可改名或新开终端），不影响进程。
    ///
    /// # 已知误判（有意为之）
    ///
    /// `codex --version` 会被判成 codex：判据只看首个 token。要区分「启动 TUI」与「问版本」
    /// 得理解每个 CLI 的参数表，那是另一量级的维护成本（PRD「已知取舍」第 3 条）。
    #[must_use]
    pub fn resolve_command(&self, line: &str) -> Option<&str> {
        let name = command_basename(first_executable_token(line)?)?;
        self.agents
            .iter()
            .find(|agent| command_basename(&agent.command).is_some_and(|c| c == name))
            .map(|agent| agent.id.as_str())
    }
}

/// 首个**可执行 token**：跳过前导的 env 赋值与一层 `sudo` / `env` 前缀。
///
/// 「只剥一层」是刻意的：`sudo -u root claude` 的 `-u` 会被当成命令（不命中 ⇒ 不升级）。
/// 递归解析 shell 语法（引号拼接、`$(...)`、别名）不在本判据的范围内 —— 认不出就保持
/// 「这不是 agent 启动命令」，而不是猜。
fn first_executable_token(line: &str) -> Option<&str> {
    let mut prefix_used = false;
    for token in line.split_whitespace() {
        if is_env_assignment(token) {
            continue;
        }
        if !prefix_used && matches!(token, "sudo" | "env") {
            prefix_used = true;
            continue;
        }
        return Some(token);
    }
    None
}

/// `NAME=value` 形态的环境变量赋值（`NAME` 必须是 shell 标识符）。
///
/// 不认这一段的话 `FOO=1 claude` 的首个 token 是 `FOO=1`，那条命令永远认不出来；
/// 而 `--flag=value` 这种（首字符不是标识符）不会被误跳过。
fn is_env_assignment(token: &str) -> bool {
    let Some((name, _value)) = token.split_once('=') else {
        return false;
    };
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// 可执行文件名：去引号 → 取 `file_name`（绝对 / 相对路径都成）→ 剥 Windows 后缀。
///
/// 任一步拿不到名字就返回 `None`（空 token / 非 UTF-8）："认不出"必须保持为"不命中"。
fn command_basename(token: &str) -> Option<&str> {
    let token = token.trim_matches(|c| c == '\'' || c == '"');
    let name = std::path::Path::new(token).file_name()?.to_str()?;
    Some(strip_windows_extension(name))
}

/// 剥掉 `.exe` / `.cmd` / `.bat`（大小写不敏感：Windows 的文件名不区分大小写）。
///
/// 刻意不 `#[cfg]`：这是一条字符串判据，不是平台能力。
fn strip_windows_extension(name: &str) -> &str {
    const EXTENSIONS: [&str; 3] = [".exe", ".cmd", ".bat"];
    for extension in EXTENSIONS {
        let Some(split) = name.len().checked_sub(extension.len()) else {
            continue;
        };
        // 后缀是 ASCII，`split` 一定落在字符边界上。
        if split > 0
            && name
                .get(split..)
                .is_some_and(|tail| tail.eq_ignore_ascii_case(extension))
        {
            return &name[..split];
        }
    }
    name
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::agent::chat_launch::ChatLaunch;

    /// 手工在纯 shell 里敲 agent CLI 时，这一行启动的是哪个 agent。
    ///
    /// 判据只回答「首个 token 的 basename 命中哪个已注册命令」—— 命中 ⇒ 该 agent 的 id。
    #[test]
    fn resolves_a_bare_command() {
        let manager = AgentManager::new();
        assert_eq!(manager.resolve_command("claude"), Some("claude-code"));
        assert_eq!(manager.resolve_command("  codex  "), Some("codex"));
    }

    /// 绝对 / 相对路径都取 `file_name`：用户可能敲 `~` 展开后的全路径或 `./bin/claude`。
    ///
    /// 夹具路径由平台推导（红线 13：不硬编码 POSIX 绝对路径）。
    #[test]
    fn resolves_an_absolute_path() {
        let manager = AgentManager::new();
        let absolute = std::env::temp_dir().join("bin").join("claude");
        assert_eq!(
            manager.resolve_command(&absolute.to_string_lossy()),
            Some("claude-code")
        );
        assert_eq!(manager.resolve_command("./bin/codex"), Some("codex"));
    }

    /// 前导 env 赋值与 `sudo` / `env` 前缀不是命令本身。
    #[test]
    fn strips_env_assignments_and_sudo() {
        let manager = AgentManager::new();
        assert_eq!(manager.resolve_command("FOO=1 claude"), Some("claude-code"));
        assert_eq!(
            manager.resolve_command("FOO=1 BAR=2 sudo claude --resume"),
            Some("claude-code")
        );
        assert_eq!(manager.resolve_command("env FOO=1 codex"), Some("codex"));
    }

    /// 参数一律不看：`claude --version` 也判成启动（PRD「已知取舍」第 3 条）。
    #[test]
    fn ignores_arguments_after_the_command() {
        let manager = AgentManager::new();
        assert_eq!(manager.resolve_command("codex --version"), Some("codex"));
        assert_eq!(
            manager.resolve_command("claude -p 'hello'"),
            Some("claude-code")
        );
    }

    #[test]
    fn rejects_unknown_commands() {
        let manager = AgentManager::new();
        for line in ["ls", "git status", "npm test", "", "   "] {
            assert_eq!(manager.resolve_command(line), None, "{line:?}");
        }
    }

    /// `claude` 出现在行中间时它是**参数**，不是被启动的命令。
    #[test]
    fn rejects_a_command_mentioned_mid_line() {
        let manager = AgentManager::new();
        assert_eq!(manager.resolve_command("echo claude"), None);
        assert_eq!(manager.resolve_command("cat claude.log"), None);
    }

    /// 自定义 agent 的判据是它**自己的** `command`，不是内置表。
    #[test]
    fn matches_custom_agents_by_their_own_command() {
        let mut manager = AgentManager::new();
        manager.add_agent(AgentConfig {
            id: "mine".into(),
            name: "Mine".into(),
            command: "my-agent".into(),
            ..Default::default()
        });
        assert_eq!(manager.resolve_command("my-agent --flag"), Some("mine"));
    }

    /// 引号与 Windows 可执行后缀都是**字符串**判据，不带 `#[cfg]`（红线 10 的反面例子）。
    ///
    /// 后缀大小写不敏感（Windows 文件名不区分大小写），**命令名本身逐字比较** ——
    /// 命令名是用户在配置里写的那个字串，不改写它。
    #[test]
    fn strips_quotes_and_windows_suffixes() {
        let manager = AgentManager::new();
        assert_eq!(manager.resolve_command("'claude'"), Some("claude-code"));
        assert_eq!(manager.resolve_command("\"claude\""), Some("claude-code"));
        assert_eq!(manager.resolve_command("claude.exe"), Some("claude-code"));
        assert_eq!(manager.resolve_command("claude.CMD"), Some("claude-code"));
        assert_eq!(manager.resolve_command("CLAUDE"), None, "命令名逐字比较");
    }

    /// 同名命令取**先注册**的那条（`get_agents` 的顺序即优先级）。
    #[test]
    fn first_registered_agent_wins_on_a_shared_command() {
        let mut manager = AgentManager::new();
        manager.add_agent(AgentConfig {
            id: "my-claude".into(),
            name: "My Claude".into(),
            command: "claude".into(),
            ..Default::default()
        });
        assert_eq!(
            manager.resolve_command("claude"),
            Some("claude-code"),
            "内置先注册 ⇒ 共用命令时它胜出"
        );
    }

    #[test]
    fn should_initialize_with_eleven_presets() {
        let manager = AgentManager::new();
        assert_eq!(manager.get_agents().len(), 11);
    }

    #[test]
    fn should_include_grok_default_agent() {
        let manager = AgentManager::new();
        let agent = manager
            .get_agent("grok")
            .expect("grok should be a default agent");
        assert_eq!(agent.command, "grok");
        assert_eq!(agent.icon.as_deref(), Some("grok.ico"));
        assert!(agent.is_builtin);
    }

    #[test]
    fn should_mark_all_default_agents_as_builtin_with_skill_path() {
        let manager = AgentManager::new();
        for agent in manager.get_agents() {
            assert!(
                agent.is_builtin,
                "default agent {} should be marked is_builtin",
                agent.id
            );
            assert!(
                agent.skill_path.is_some(),
                "default agent {} should have skill_path",
                agent.id
            );
        }
    }

    #[test]
    fn should_find_agent_by_id() {
        let manager = AgentManager::new();
        let agent = manager.get_agent("opencode");
        assert!(agent.is_some());
        // name 为 display name（provider 提供），非 id。
        assert_eq!(agent.unwrap().name, "OpenCode");
    }

    #[test]
    fn should_return_none_for_unknown_id() {
        let manager = AgentManager::new();
        assert!(manager.get_agent("nonexistent").is_none());
    }

    #[test]
    fn should_add_custom_agent() {
        let mut manager = AgentManager::new();
        let before = manager.get_agents().len();
        let custom = AgentConfig {
            id: "custom".into(),
            name: "Custom Agent".into(),
            command: "custom".into(),
            ..Default::default()
        };
        manager.add_agent(custom);
        assert_eq!(manager.get_agents().len(), before + 1);
        assert!(manager.get_agent("custom").is_some());
    }

    /// 信任标识入口归一：自定义 id 携带伪造的 `is_builtin: true` 一律被清零
    /// （契约见 `.trellis/spec/backend/type-safety.md`「防御契约」）。
    #[test]
    fn should_strip_forged_builtin_flag_on_custom_id() {
        let mut manager = AgentManager::new();
        manager.add_agent(AgentConfig {
            id: "custom:forged".into(),
            name: "Forged".into(),
            command: "forged".into(),
            is_builtin: true, // 伪造：前端可构造 / 持久化文件可手改
            ..Default::default()
        });

        let stored = manager.get_agent("custom:forged").expect("registered");
        assert!(!stored.is_builtin, "自定义 id 的信任标识必须清零");
        assert!(!manager.is_builtin_id("custom:forged"));
    }

    /// 内置 id 的覆盖仍保留内置身份（清零只作用于非内置分支）。
    #[test]
    fn should_keep_builtin_identity_on_builtin_id_override() {
        let mut manager = AgentManager::new();
        let builtin_id = manager
            .get_agents()
            .iter()
            .find(|a| a.is_builtin)
            .expect("a builtin agent")
            .id
            .clone();

        manager.add_agent(AgentConfig {
            id: builtin_id.clone(),
            name: "Overridden".into(),
            command: "overridden".into(),
            is_builtin: false, // 覆盖层不带身份，身份由 Manager 决定
            ..Default::default()
        });

        let stored = manager.get_agent(&builtin_id).expect("present");
        assert!(stored.is_builtin, "内置 id 的身份不得被覆盖层清零");
        assert_eq!(stored.name, "Overridden");
    }

    #[test]
    fn should_remove_custom_agent() {
        let mut manager = AgentManager::new();
        let before = manager.get_agents().len();
        manager.add_agent(AgentConfig {
            id: "temp".into(),
            name: "Temp".into(),
            command: "temp".into(),
            ..Default::default()
        });
        assert!(manager.get_agent("temp").is_some());
        manager.remove_agent("temp");
        assert_eq!(manager.get_agents().len(), before);
        assert!(manager.get_agent("temp").is_none());
    }

    #[test]
    fn should_not_panic_when_removing_nonexistent() {
        let mut manager = AgentManager::new();
        let before = manager.get_agents().len();
        manager.remove_agent("nonexistent");
        assert_eq!(manager.get_agents().len(), before);
    }

    #[test]
    fn should_contain_all_expected_presets() {
        let manager = AgentManager::new();
        let agents = manager.get_agents();
        let ids: Vec<&str> = agents.iter().map(|a| a.id.as_str()).collect();
        for expected in [
            "opencode",
            "claude-code",
            "gemini",
            "codex",
            "qoder",
            "codebuddy",
            "pi",
            "omp",
            "reasonix",
            "grok",
        ] {
            assert!(
                ids.contains(&expected),
                "missing default agent {expected}: {ids:?}"
            );
        }
    }

    #[test]
    fn should_have_all_agents_enabled_by_default() {
        let manager = AgentManager::new();
        assert!(manager.get_agents().iter().all(|a| a.enabled));
    }

    #[tokio::test]
    async fn should_check_installed_returns_map_on_local_target() {
        let manager = AgentManager::new();
        let ids = vec!["opencode".to_string()];
        let commands = manager.resolve_commands(&ids);
        // hermetic：注入假 checker，不触文件系统
        let result =
            AgentManager::check_installed_with(&commands, |cmd| async move { cmd == "opencode" })
                .await;
        assert_eq!(result.get("opencode"), Some(&true));
    }

    #[tokio::test]
    async fn should_check_installed_returns_false_for_unknown() {
        let manager = AgentManager::new();
        let ids = vec!["nonexistent".to_string()];
        let commands = manager.resolve_commands(&ids);
        assert_eq!(commands[0].1, None);
        let result = AgentManager::check_installed_with(&commands, |_| async { true }).await;
        // None command → false，不调用 checker
        assert_eq!(result.get("nonexistent"), Some(&false));
    }

    #[tokio::test]
    async fn should_check_installed_empty_input() {
        let result = AgentManager::check_installed_with(&[], |_| async { true }).await;
        assert!(result.is_empty());
    }

    #[tokio::test]
    async fn should_check_installed_with_injected_checker() {
        let commands = vec![
            ("a".to_string(), Some("exists".to_string())),
            ("b".to_string(), Some("missing".to_string())),
            ("c".to_string(), None),
        ];
        let result =
            AgentManager::check_installed_with(&commands, |cmd| async move { cmd == "exists" })
                .await;
        assert_eq!(result.get("a"), Some(&true));
        assert_eq!(result.get("b"), Some(&false));
        assert_eq!(result.get("c"), Some(&false));
    }

    #[test]
    fn should_resolve_commands_for_known_and_unknown() {
        let manager = AgentManager::new();
        let ids = vec!["opencode".into(), "nope".into()];
        let commands = manager.resolve_commands(&ids);
        assert_eq!(commands.len(), 2);
        assert_eq!(commands[0].1.as_deref(), Some("opencode"));
        assert_eq!(commands[1].1, None);
    }

    #[test]
    fn should_override_builtin_agent_in_place() {
        let mut manager = AgentManager::new();
        let before = manager.get_agents().len();
        let overridden = AgentConfig {
            id: "opencode".into(),
            name: "OpenCode (custom)".into(),
            command: "my-opencode".into(),
            ..Default::default()
        };
        manager.add_agent(overridden);
        // 原位替换：长度不变、取回的是覆盖值、内置身份保留
        assert_eq!(manager.get_agents().len(), before);
        let agent = manager.get_agent("opencode").unwrap();
        assert_eq!(agent.command, "my-opencode");
        assert_eq!(agent.name, "OpenCode (custom)");
        assert!(agent.is_builtin, "override must keep is_builtin identity");
    }

    #[test]
    fn should_reset_builtin_agent_to_factory_default() {
        let mut manager = AgentManager::new();
        let overridden = AgentConfig {
            id: "opencode".into(),
            name: "OpenCode (custom)".into(),
            command: "my-opencode".into(),
            ..Default::default()
        };
        manager.add_agent(overridden);
        assert_eq!(
            manager.get_agent("opencode").unwrap().command,
            "my-opencode"
        );

        manager.remove_agent("opencode");
        // 恢复出厂：仍在列表（未删除），值为内置原值
        assert!(manager.get_agent("opencode").is_some());
        let agent = manager.get_agent("opencode").unwrap();
        assert_eq!(agent.command, "opencode");
        assert_eq!(agent.name, "OpenCode");
    }

    /// `is_overridden` 必须由 `AgentManager` 自己回答 —— 前端不再保管键集合。
    ///
    /// 判据是「谁拥有这个知识」：后端知道 `add_agent`/`remove_agent`/启动恢复
    /// 都做了什么，前端只能靠旁路记录去猜。
    #[test]
    fn get_agents_reports_override_state() {
        let mut manager = AgentManager::new();

        // 出厂状态：全部非覆盖。
        let before = manager.get_agents();
        assert!(before.iter().all(|a| !a.is_overridden));

        // 覆盖一个内置 agent。
        manager.add_agent(AgentConfig {
            id: "gemini".into(),
            name: "Gemini Custom".into(),
            command: "gemini-custom".into(),
            ..Default::default()
        });
        let after = manager.get_agents();
        let gemini = after.iter().find(|a| a.id == "gemini").unwrap();
        assert!(gemini.is_overridden, "覆盖后必须标记");
        assert!(gemini.is_builtin, "覆盖不改变内置身份");
        assert!(
            after
                .iter()
                .filter(|a| a.id != "gemini")
                .all(|a| !a.is_overridden),
            "其它 agent 不受影响"
        );

        // 恢复出厂 → 标记清除。
        manager.remove_agent("gemini");
        let restored = manager.get_agents();
        let gemini = restored.iter().find(|a| a.id == "gemini").unwrap();
        assert!(!gemini.is_overridden, "Reset 后标记必须清除");
        assert_eq!(gemini.command, "gemini", "回到出厂命令");
    }

    /// 自定义 agent 恒不标记为「覆盖」—— 删掉它就是删掉，谈不上覆盖。
    #[test]
    fn custom_agents_are_never_marked_overridden() {
        let mut manager = AgentManager::new();
        manager.add_agent(AgentConfig {
            id: "mine".into(),
            name: "Mine".into(),
            command: "mine".into(),
            ..Default::default()
        });

        let mine = manager
            .get_agents()
            .into_iter()
            .find(|a| a.id == "mine")
            .unwrap();
        assert!(!mine.is_builtin);
        assert!(!mine.is_overridden);
    }

    #[test]
    fn should_restore_overrides_from_config() {
        let mut manager = AgentManager::new();
        let overrides = HashMap::from([(
            "gemini".to_string(),
            AgentConfig {
                id: "gemini".into(),
                name: "Gemini Custom".into(),
                command: "gemini-custom".into(),
                ..Default::default()
            },
        )]);
        manager.restore_overrides(&overrides);
        let agent = manager.get_agent("gemini").unwrap();
        assert_eq!(agent.command, "gemini-custom");
        assert!(agent.is_builtin);
        // 未知 id 忽略
        let bad = HashMap::from([(
            "nonexistent".to_string(),
            AgentConfig {
                id: "nonexistent".into(),
                ..Default::default()
            },
        )]);
        manager.restore_overrides(&bad);
        assert!(manager.get_agent("nonexistent").is_none());
    }

    /// **`chat` 是出厂事实，覆盖层改不动它。**
    ///
    /// 覆盖层是整份快照，旧文件里必然躺着当时那份 `chat`。让它生效 = 出厂
    /// 协议的后续修正被永久挡回（spec §10.5d 事故形态）。
    ///
    /// 变异验证：删掉 `applied.chat = factory_chat` → 本用例红。
    #[test]
    fn override_cannot_rewrite_the_builtin_chat_protocol() {
        let mut manager = AgentManager::new();
        let factory = manager.get_agent("pi").expect("builtin pi").chat.clone();
        assert!(factory.is_some(), "pi 出厂就有 chat");

        // 旧快照里塞一个**完全不同**的协议，并关掉 chat。
        let overrides = HashMap::from([(
            "pi".to_string(),
            AgentConfig {
                id: "pi".into(),
                name: "Pi".into(),
                chat: Some(ChatLaunch {
                    program: Some("someone-elses-acp".into()),
                    args: vec!["acp".into()],
                    ..Default::default()
                }),
                chat_enabled: Some(false),
                ..Default::default()
            },
        )]);
        manager.restore_overrides(&overrides);

        let agent = manager.get_agent("pi").unwrap();
        assert_eq!(agent.chat, factory, "出厂协议不得被覆盖层改写");
        assert_eq!(agent.chat_enabled, Some(false), "用户偏好照旧生效");
        assert!(!agent.is_chat_agent(), "关掉后不再算 chat agent");
    }

    /// 覆盖层的其余字段（`command` / `args` / `deploy` / `detection`）**仍然生效**。
    ///
    /// 这条是「只有 `chat` 被锁」的反向保证 —— 别为了锁 `chat` 把整份覆盖废掉。
    #[test]
    fn override_still_applies_everything_but_chat() {
        let mut manager = AgentManager::new();
        let overrides = HashMap::from([(
            "pi".to_string(),
            AgentConfig {
                id: "pi".into(),
                name: "Pi Renamed".into(),
                command: "pi-custom".into(),
                args: vec!["--mine".into()],
                prompt_args: Some(vec!["-p".into()]),
                ..Default::default()
            },
        )]);
        manager.restore_overrides(&overrides);

        let agent = manager.get_agent("pi").unwrap();
        assert_eq!(agent.name, "Pi Renamed");
        assert_eq!(agent.command, "pi-custom");
        assert_eq!(agent.args, vec!["--mine"]);
        assert_eq!(agent.prompt_args, Some(vec!["-p".into()]));
        assert!(agent.chat.is_some(), "chat 仍是出厂值");
    }

    /// **幂等**：连续恢复两次结果相同（启动期只调一次，但语义必须成立）。
    #[test]
    fn restore_overrides_is_idempotent() {
        let mut manager = AgentManager::new();
        let overrides = HashMap::from([(
            "opencode".to_string(),
            AgentConfig {
                id: "opencode".into(),
                name: "OC".into(),
                command: "oc".into(),
                chat: Some(ChatLaunch::default()),
                ..Default::default()
            },
        )]);
        manager.restore_overrides(&overrides.clone().into_iter().collect());
        let once = manager.get_agent("opencode").unwrap().clone();
        manager.restore_overrides(&overrides);
        let twice = manager.get_agent("opencode").unwrap().clone();
        assert_eq!(once.chat, twice.chat);
        assert_eq!(once.command, twice.command);
    }

    #[test]
    fn should_resolve_prompt_args_for_opencode() {
        let manager = AgentManager::new();
        let agent = manager.get_agent("opencode").unwrap();
        let args = agent.resolve_prompt_args();
        assert!(args.is_some());
        assert!(args.unwrap().contains(&"run".to_string()));
    }

    #[test]
    fn should_resolve_post_prompt_args_for_claude() {
        let manager = AgentManager::new();
        let agent = manager.get_agent("claude-code").unwrap();
        let args = agent.resolve_post_prompt_args();
        assert!(args.contains(&"--dangerously-skip-permissions".to_string()));
    }

    #[test]
    fn should_return_empty_vec_for_agent_without_post_prompt_args() {
        let manager = AgentManager::new();
        let agent = manager.get_agent("opencode").unwrap();
        let args = agent.resolve_post_prompt_args();
        assert!(args.is_empty());
    }

    // ── T3：help 门控 flag 探测注入（opencode `--standalone`）────────────────

    /// help 输出声明 `--standalone` ⇒ opencode 的 `args` 与 `interactive_prompt_args`
    /// 都前置注入；探测命令按数据表构造（`opencode --help`）。
    #[tokio::test]
    async fn probed_flags_inject_standalone_into_opencode_args_and_interactive_prompt_args() {
        use crate::agent::probing::ProbeRequest;

        let mut manager = AgentManager::new();
        let seen = Arc::new(std::sync::Mutex::new(Vec::<ProbeRequest>::new()));
        let seen_in = Arc::clone(&seen);
        manager
            .ensure_probed_flags_with(move |request| {
                seen_in.lock().expect("lock").push(request);
                async {
                    Some(
                        "Usage: opencode [options]\n  --standalone  Run with a private server"
                            .to_string(),
                    )
                }
            })
            .await;

        let agent = manager.get_agent("opencode").expect("opencode");
        assert_eq!(agent.args, vec!["--standalone"]);
        assert_eq!(
            agent.interactive_prompt_args,
            Some(vec!["--standalone".into(), "--prompt".into()])
        );

        let seen = seen.lock().expect("lock");
        assert_eq!(seen.len(), 1, "数据表只声明了一个待探测 agent");
        assert_eq!(seen[0].agent_id, "opencode");
        assert_eq!(seen[0].command, "opencode");
        assert_eq!(seen[0].args, vec!["--help"]);
    }

    /// 旧版 opencode 的 help 不含 `--standalone` ⇒ 参数原样、不报错（R8 退化）。
    #[tokio::test]
    async fn probed_flags_are_not_injected_for_legacy_opencode() {
        let mut manager = AgentManager::new();
        let before = manager.get_agent("opencode").expect("opencode").clone();
        manager
            .ensure_probed_flags_with(|_| async {
                Some("Usage: opencode [options]\n  --prompt  Prefill prompt".to_string())
            })
            .await;

        let after = manager.get_agent("opencode").expect("opencode");
        assert_eq!(after.args, before.args);
        assert_eq!(
            after.interactive_prompt_args,
            before.interactive_prompt_args
        );
    }

    /// 探测失败 / 空输出 ⇒ 视为不支持：不注入、不报错、不阻塞（不 panic）。
    #[tokio::test]
    async fn failed_or_empty_probe_output_degrades_without_injection() {
        for output in [None, Some(String::new()), Some("  \n\t ".to_string())] {
            let mut manager = AgentManager::new();
            let probe_output = output.clone();
            manager
                .ensure_probed_flags_with(move |_| {
                    let output = probe_output.clone();
                    async move { output }
                })
                .await;

            let agent = manager.get_agent("opencode").expect("opencode");
            assert!(
                agent.args.is_empty(),
                "探测失败/空输出不得注入 args（output={output:?}）"
            );
            assert_eq!(
                agent.interactive_prompt_args,
                Some(vec!["--prompt".into()]),
                "既有 --prompt 保持原样"
            );
        }
    }

    /// 探测范围由数据表决定：只为声明的 agent 发请求；其他 agent 配置不受影响。
    #[tokio::test]
    async fn probe_scope_is_data_driven_and_leaves_other_agents_untouched() {
        use crate::agent::probing::ProbeRequest;

        let mut manager = AgentManager::new();
        let before: Vec<(String, Vec<String>, Option<Vec<String>>)> = manager
            .get_agents()
            .into_iter()
            .filter(|a| a.id != "opencode")
            .map(|a| (a.id, a.args, a.interactive_prompt_args))
            .collect();

        let seen = Arc::new(std::sync::Mutex::new(Vec::<ProbeRequest>::new()));
        let seen_in = Arc::clone(&seen);
        manager
            .ensure_probed_flags_with(move |request| {
                seen_in.lock().expect("lock").push(request);
                async { Some("--standalone".to_string()) }
            })
            .await;

        let seen = seen.lock().expect("lock");
        let probed_ids: Vec<&str> = seen.iter().map(|r| r.agent_id.as_str()).collect();
        assert_eq!(probed_ids, vec!["opencode"], "探测只按数据表发起");
        drop(seen);

        for agent in manager
            .get_agents()
            .into_iter()
            .filter(|a| a.id != "opencode")
        {
            let expected = before
                .iter()
                .find(|(id, _, _)| id == &agent.id)
                .unwrap_or_else(|| panic!("missing snapshot for {}", agent.id));
            assert_eq!(agent.args, expected.1, "{} 的 args 不应被改动", agent.id);
            assert_eq!(
                agent.interactive_prompt_args, expected.2,
                "{} 的交互参数不应被改动",
                agent.id
            );
        }
    }

    /// 探测结果缓存进 manager：连续三次读快照只跑一次探测器。
    #[tokio::test]
    async fn ensure_probed_flags_with_probes_only_once_per_manager() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let mut manager = AgentManager::new();
        let calls = Arc::new(AtomicUsize::new(0));
        for _ in 0..3 {
            let calls = Arc::clone(&calls);
            manager
                .ensure_probed_flags_with(move |_| {
                    let calls = Arc::clone(&calls);
                    async move {
                        calls.fetch_add(1, Ordering::SeqCst);
                        Some("--standalone".to_string())
                    }
                })
                .await;
        }
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "进程生命周期内只应探测一次"
        );
    }

    /// 重复应用幂等；既有 `args` / `interactive_prompt_args` 的顺序保持不变，
    /// 注入的 flag 前置。
    #[tokio::test]
    async fn applying_probed_flags_is_idempotent_and_preserves_existing_args() {
        let mut manager = AgentManager::new();
        manager.add_agent(AgentConfig {
            id: "opencode".into(),
            name: "OpenCode".into(),
            command: "opencode".into(),
            args: vec!["--existing".into()],
            interactive_prompt_args: Some(vec!["--prompt".into(), "--after".into()]),
            ..Default::default()
        });

        for _ in 0..2 {
            manager
                .ensure_probed_flags_with(|_| async {
                    Some("--standalone  Run with a private server".to_string())
                })
                .await;
        }

        let agent = manager.get_agent("opencode").expect("opencode");
        assert_eq!(agent.args, vec!["--standalone", "--existing"]);
        assert_eq!(
            agent.interactive_prompt_args,
            Some(vec![
                "--standalone".into(),
                "--prompt".into(),
                "--after".into()
            ]),
            "只注入一次且保留既有参数顺序"
        );
    }

    /// `interactive_prompt_args` 为 `None` 时只注入 `args`，不凭空创建交互参数。
    #[tokio::test]
    async fn injection_does_not_create_missing_interactive_prompt_args() {
        let mut manager = AgentManager::new();
        manager.add_agent(AgentConfig {
            id: "opencode".into(),
            name: "OpenCode".into(),
            command: "opencode".into(),
            args: vec![],
            interactive_prompt_args: None,
            ..Default::default()
        });
        manager
            .ensure_probed_flags_with(|_| async { Some("--standalone".to_string()) })
            .await;

        let agent = manager.get_agent("opencode").expect("opencode");
        assert_eq!(agent.args, vec!["--standalone"]);
        assert_eq!(agent.interactive_prompt_args, None);
    }

    /// 探测完成后配置被复位 / 覆盖：缓存的探测结果继续生效（不丢 `--standalone`）。
    #[tokio::test]
    async fn cached_probe_flags_survive_reset_override_and_restore() {
        let mut manager = AgentManager::new();
        manager
            .ensure_probed_flags_with(|_| async { Some("--standalone".to_string()) })
            .await;

        // ① 恢复出厂（内置 id）
        manager.remove_agent("opencode");
        let reset = manager.get_agent("opencode").expect("opencode");
        assert_eq!(reset.args, vec!["--standalone"]);

        // ② 覆盖为不带 flag 的配置
        manager.add_agent(AgentConfig {
            id: "opencode".into(),
            name: "OpenCode".into(),
            command: "custom-opencode".into(),
            args: vec!["--foo".into()],
            interactive_prompt_args: Some(vec!["--prompt".into()]),
            ..Default::default()
        });
        let overridden = manager.get_agent("opencode").expect("opencode");
        assert_eq!(overridden.args, vec!["--standalone", "--foo"]);
        assert_eq!(
            overridden.interactive_prompt_args,
            Some(vec!["--standalone".into(), "--prompt".into()])
        );

        // ③ 启动期恢复覆盖（在探测已缓存时也无损）
        let overrides = HashMap::from([(
            "opencode".to_string(),
            AgentConfig {
                id: "opencode".into(),
                name: "OpenCode Restored".into(),
                command: "restored-opencode".into(),
                interactive_prompt_args: Some(vec!["--prompt".into()]),
                ..Default::default()
            },
        )]);
        manager.restore_overrides(&overrides);
        let restored = manager.get_agent("opencode").expect("opencode");
        assert_eq!(restored.args, vec!["--standalone"]);
    }

    /// 生产入口（`&Mutex<AgentManager>`）在无探测请求时不会启动进程、锁不跨 await、
    /// 正常返回并保留配置（hermetic：命令为空 ⇒ 请求表为空）。
    #[tokio::test]
    async fn ensure_probed_flags_wrapper_handles_no_requests_without_process() {
        let manager = std::sync::Mutex::new(AgentManager::new());
        manager.lock().expect("lock").add_agent(AgentConfig {
            id: "opencode".into(),
            name: "OpenCode".into(),
            command: String::new(),
            ..Default::default()
        });

        AgentManager::ensure_probed_flags(&manager)
            .await
            .expect("probe wrapper ok");
        AgentManager::ensure_probed_flags(&manager)
            .await
            .expect("second ensure uses cache");

        let agent = manager
            .lock()
            .expect("lock")
            .get_agent("opencode")
            .expect("opencode")
            .clone();
        assert!(agent.args.is_empty());
    }
}
