//! Theme synchronization service for local, WSL, and remote agents.

use std::fs;
use std::path::Path;

use anyhow::Result;
use serde_json::json;

use crate::common::utils::command::ssh::exec;
use crate::theme::common::{
    base64_std, ensure_wsl_dir, map_theme_name, read_config_bool, read_neeko_theme, shell_escape,
    sync_wsl_theme_json, write_wsl_file, wsl_home, wsl_target,
};
use crate::theme::{opencode, pi};

/// 区分不同项目类型，用于路由主题安装/配置操作
#[derive(Clone)]
pub enum ThemeContext {
    /// Local machine context.
    Local,
    /// WSL distribution context with distro name.
    Wsl(String),
}

/// Theme 同步策略枚举 — 新增 Agent 只需加一个 variant + 数据方法
pub enum ThemeStrategy {
    /// OpenCode agent theme sync.
    OpenCode,
    /// Pi agent theme sync.
    Pi,
}

impl ThemeStrategy {
    /// Returns all registered theme strategies.
    #[must_use]
    pub const fn all() -> [Self; 2] {
        [Self::OpenCode, Self::Pi]
    }

    /// Returns the display name of this strategy.
    #[allow(clippy::must_use_candidate)]
    pub const fn name(&self) -> &'static str {
        match self {
            Self::OpenCode => "OpenCode",
            Self::Pi => "Pi",
        }
    }

    /// Log prefix shared by all sync logs.
    const fn log_tag(&self) -> &'static str {
        match self {
            Self::OpenCode => "[OpenCodeTheme]",
            Self::Pi => "[PiTheme]",
        }
    }

    /// WSL-scoped log prefix.
    const fn wsl_log_tag(&self) -> &'static str {
        match self {
            Self::OpenCode => "[WSL][Theme]",
            Self::Pi => "[WSL][PiTheme]",
        }
    }

    /// SSH-scoped log prefix.
    const fn ssh_log_tag(&self) -> &'static str {
        match self {
            Self::OpenCode => "[SSH][Theme]",
            Self::Pi => "[SSH][PiTheme]",
        }
    }

    /// Remote theme label used in install logs.
    const fn remote_theme_name(&self) -> &'static str {
        match self {
            Self::OpenCode => "theme",
            Self::Pi => "Pi theme",
        }
    }

    /// User config key that toggles this strategy.
    const fn config_key(&self) -> &'static str {
        match self {
            Self::OpenCode => "enableOpenCodeThemeSync",
            Self::Pi => "enablePiThemeSync",
        }
    }

    /// Home-relative directory holding the installed theme JSON files.
    const fn themes_dir_rel(&self) -> &'static str {
        match self {
            Self::OpenCode => ".config/opencode/themes",
            Self::Pi => ".pi/agent/themes",
        }
    }

    /// Project-relative config directory.
    const fn project_dir_name(&self) -> &'static str {
        match self {
            Self::OpenCode => ".opencode",
            Self::Pi => ".pi",
        }
    }

    /// Project config file name (carries a `theme` field).
    const fn config_file_name(&self) -> &'static str {
        match self {
            Self::OpenCode => "tui.json",
            Self::Pi => "settings.json",
        }
    }

    /// Backup file name next to the project config.
    const fn backup_file_name(&self) -> &'static str {
        match self {
            Self::OpenCode => "tui.json.neeko.bak",
            Self::Pi => "settings.json.neeko.bak",
        }
    }

    /// The five theme JSON payloads installed for this agent.
    fn theme_files(&self) -> [(&'static str, serde_json::Value); 5] {
        match self {
            Self::OpenCode => opencode::theme_files(),
            Self::Pi => pi::theme_files(),
        }
    }

    /// Whether this theme strategy is enabled in user config.
    #[must_use]
    pub fn is_enabled(&self) -> bool {
        read_config_bool(self.config_key())
    }

    /// Installs the theme JSON files into the user-level theme directory.
    pub fn install_theme_files(&self) -> Result<()> {
        let home =
            dirs::home_dir().ok_or_else(|| anyhow::anyhow!("Failed to get home directory"))?;
        let themes_dir = home.join(self.themes_dir_rel());
        fs::create_dir_all(&themes_dir)?;

        for (name, theme_json) in &self.theme_files() {
            let path = themes_dir.join(format!("{name}.json"));
            fs::write(&path, serde_json::to_string_pretty(theme_json)?)?;
        }

        log::info!(
            "{} Installed theme files to {}",
            self.log_tag(),
            themes_dir.display()
        );
        Ok(())
    }

    /// Writes the theme config to a local project directory.
    ///
    /// 备份用户现有配置，合并 `theme` 字段后写回；内容未变时不写盘。
    pub fn sync_local(&self, project_path: &str, theme: &str) -> Result<()> {
        let dir = Path::new(project_path).join(self.project_dir_name());
        let config_path = dir.join(self.config_file_name());
        let backup_path = dir.join(self.backup_file_name());
        let theme_name = map_theme_name(theme);
        let mut wrote = false;

        fs::create_dir_all(&dir)?;

        if config_path.exists() {
            // 备份（仅在没有备份时备份，避免覆盖用户手动恢复后的备份）
            if !backup_path.exists() {
                if let Err(e) = fs::copy(&config_path, &backup_path) {
                    log::warn!(
                        "{} Failed to backup {}: {}",
                        self.log_tag(),
                        self.config_file_name(),
                        e
                    );
                }
            }

            // 读取并合并
            match fs::read_to_string(&config_path) {
                Ok(content) => {
                    let mut config: serde_json::Value =
                        serde_json::from_str(&content).unwrap_or_else(|_| json!({}));
                    if let Some(obj) = config.as_object_mut() {
                        obj.insert("theme".to_string(), json!(theme_name));
                    }
                    let merged = serde_json::to_string_pretty(&config)?;
                    if merged != content {
                        fs::write(&config_path, merged)?;
                        wrote = true;
                    }
                }
                Err(e) => {
                    log::warn!(
                        "{} Failed to read {}: {}",
                        self.log_tag(),
                        self.config_file_name(),
                        e
                    );
                    fs::write(
                        &config_path,
                        serde_json::to_string_pretty(&json!({ "theme": theme_name }))?,
                    )?;
                    wrote = true;
                }
            }
        } else {
            // 直接写入
            let config = json!({ "theme": theme_name });
            fs::write(&config_path, serde_json::to_string_pretty(&config)?)?;
            wrote = true;
        }

        if wrote {
            log::info!(
                "{} Written {} to {} with theme={}",
                self.log_tag(),
                self.config_file_name(),
                config_path.display(),
                theme_name
            );
        } else {
            log::debug!(
                "{} Skip writing {} (unchanged): {}",
                self.log_tag(),
                self.config_file_name(),
                config_path.display()
            );
        }

        Ok(())
    }

    /// Installs the theme JSON files inside a WSL distribution.
    pub async fn install_wsl_theme_files(&self, distro: &str) -> Result<()> {
        let target = wsl_target(distro);
        // 先把 `$HOME` 解析成绝对路径，再当字面量用（单引号转义后不再依赖 shell 展开）。
        let themes_dir = format!("{}/{}", wsl_home(&target).await?, self.themes_dir_rel());
        ensure_wsl_dir(&target, &themes_dir).await?;
        log::debug!(
            "{} mkdir -p {} (distro={})",
            self.wsl_log_tag(),
            themes_dir,
            distro
        );

        for (name, theme_json) in &self.theme_files() {
            let json_str = serde_json::to_string_pretty(theme_json)?;
            let path = format!("{themes_dir}/{name}.json");
            log::debug!(
                "{} Writing {} (distro={})",
                self.wsl_log_tag(),
                path,
                distro
            );
            if let Err(e) = write_wsl_file(&target, &path, &json_str).await {
                log::error!("{} Failed to write {}: {}", self.wsl_log_tag(), path, e);
                return Err(e);
            }
        }

        log::info!(
            "{} Installed WSL theme files for distro={}",
            self.log_tag(),
            distro
        );
        Ok(())
    }

    /// Writes the theme config inside a WSL project directory (merged).
    pub async fn sync_wsl(&self, distro: &str, project_path: &str, theme: &str) -> Result<()> {
        let theme_name = map_theme_name(theme);
        let dir = format!("{project_path}/{}", self.project_dir_name());
        let config_path = format!("{dir}/{}", self.config_file_name());
        let backup_path = format!("{dir}/{}", self.backup_file_name());

        log::debug!(
            "{} Writing {}: distro={}, path={}, theme={}",
            self.wsl_log_tag(),
            self.config_file_name(),
            distro,
            config_path,
            theme_name
        );

        let target = wsl_target(distro);
        sync_wsl_theme_json(&target, &dir, &config_path, &backup_path, theme_name).await?;

        log::info!(
            "{} Written WSL {} to {} with theme={} (merged)",
            self.log_tag(),
            self.config_file_name(),
            config_path,
            theme_name
        );
        Ok(())
    }

    /// Installs the theme JSON files on a remote server via an SSH channel.
    ///
    /// 合并为单条 shell 命令（一个 channel 只能 exec 一次）。
    pub async fn install_remote_files(
        &self,
        channel: &mut russh::Channel<russh::client::Msg>,
    ) -> Result<()> {
        let themes_dir = format!("$HOME/{}", self.themes_dir_rel());
        let mut script = format!("mkdir -p {themes_dir}");
        for (name, theme_json) in &self.theme_files() {
            let json_str = serde_json::to_string_pretty(theme_json)?;
            let encoded = base64_std(&json_str);
            let path = format!("{themes_dir}/{name}.json");
            script.push_str(&format!(" && echo '{encoded}' | base64 -d > {path}"));
        }

        log::debug!(
            "{} Installing remote {} files ({} bytes script)",
            self.ssh_log_tag(),
            self.remote_theme_name(),
            script.len()
        );
        exec(channel, &script).await?;

        log::info!(
            "{} Installed remote {} files",
            self.log_tag(),
            self.remote_theme_name()
        );
        Ok(())
    }

    /// Writes the theme config to a remote project directory via an SSH channel.
    ///
    /// 合并为单条 shell 命令（一个 channel 只能 exec 一次）；载荷是全量替换。
    pub async fn write_remote_config(
        &self,
        channel: &mut russh::Channel<russh::client::Msg>,
        project_path: &str,
        theme: &str,
    ) -> Result<()> {
        let theme_name = map_theme_name(theme);
        let dir = format!("{project_path}/{}", self.project_dir_name());
        let config_path = format!("{dir}/{}", self.config_file_name());
        let backup_path = format!("{dir}/{}", self.backup_file_name());

        let config = json!({ "theme": theme_name });
        let content = serde_json::to_string_pretty(&config)?;
        let encoded = base64_std(&content);

        // mkdir + backup + write 合并为一条命令
        let script = format!(
            "mkdir -p {} && (test -f {} && test ! -f {} && cp {} {}; true) && echo '{}' | base64 -d > {}",
            shell_escape(&dir),
            shell_escape(&config_path),
            shell_escape(&backup_path),
            shell_escape(&config_path),
            shell_escape(&backup_path),
            encoded,
            shell_escape(&config_path),
        );

        log::debug!(
            "{} Writing remote {} to {} (theme={})",
            self.ssh_log_tag(),
            self.config_file_name(),
            config_path,
            theme_name
        );
        exec(channel, &script).await?;

        log::info!(
            "{} Written remote {} to {} with theme={}",
            self.log_tag(),
            self.config_file_name(),
            config_path,
            theme_name
        );
        Ok(())
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 高层服务函数
// ═══════════════════════════════════════════════════════════════════════════════

/// 应用启动时调用：安装所有已注册策略的主题文件到全局目录
pub fn install_all_global_themes() -> Result<()> {
    for s in ThemeStrategy::all() {
        s.install_theme_files()?;
    }
    Ok(())
}

/// WSL 终端创建时调用：安装所有已注册策略的主题文件到 WSL 内部
pub async fn install_wsl_themes(distro: &str) -> Result<()> {
    for s in ThemeStrategy::all() {
        s.install_wsl_theme_files(distro).await?;
    }
    Ok(())
}

/// 项目级主题准备入口（**创建终端前调用**）：安装该环境所需的主题文件并写项目配置。
///
/// - `Local`：只在**非任务终端**时写项目配置（任务终端不需要主题产物）；
/// - `Wsl`：先安装 WSL 内主题文件（非致命，仅告警），再写项目配置；
/// - `Remote`：不做主题同步（远端会话的主题由 SSH 通道侧处理）。
pub async fn prepare_project_theme(
    env: &crate::core::project::ProjectEnvironment,
    project_path: &str,
    is_task_terminal: bool,
) {
    match env {
        crate::core::project::ProjectEnvironment::Local => {
            if is_task_terminal {
                return;
            }
            if let Err(e) = write_project_theme_config(&ThemeContext::Local, project_path).await {
                log::warn!("[theme] failed to write local project theme config: {e}");
            }
        }
        #[cfg(target_os = "windows")]
        crate::core::project::ProjectEnvironment::Wsl { distro } => {
            if let Err(e) = install_wsl_themes(distro).await {
                log::warn!("[theme] failed to install WSL theme files: {e}");
            }
            if let Err(e) =
                write_project_theme_config(&ThemeContext::Wsl(distro.clone()), project_path).await
            {
                log::warn!("[theme] failed to write WSL project theme config: {e}");
            }
        }
        crate::core::project::ProjectEnvironment::Remote { .. } => {}
    }
}

/// 统一写入项目级主题配置（本地 / WSL）
pub async fn write_project_theme_config(ctx: &ThemeContext, project_path: &str) -> Result<()> {
    let theme = read_neeko_theme().unwrap_or_else(|| "dark".to_string());
    for s in ThemeStrategy::all() {
        if !s.is_enabled() {
            continue;
        }
        match ctx {
            ThemeContext::Local => s.sync_local(project_path, &theme)?,
            ThemeContext::Wsl(distro) => s.sync_wsl(distro, project_path, &theme).await?,
        }
    }
    Ok(())
}
