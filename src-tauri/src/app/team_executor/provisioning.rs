//! 成员隔离配置目录 / 团队共享区的 provisioning（唯一有 fs / 进程副作用的一步）。

use std::path::{Path, PathBuf};

use crate::agent::team::execution::ConfigDirPlan;
use crate::common::error::AppError;
use crate::common::executor::SpawnOptions;
use crate::core::exec;
use crate::core::project::ProjectEnvironment;
use crate::AppStateWrapper;

// ─────────────────── 配置目录 provisioning（唯一有 fs / 进程副作用的一步） ───────────────────

/// 把 `McpInjection::ConfigDir` 档的隔离目录备好，并让该 CLI 把 MCP 配置写进去。
///
/// 四步，顺序即契约：
/// ```text
/// mkdir -p        → 先有目录
/// 镜像（symlink）  → 必须在 CLI **首次运行之前**：它会自己创建空 `auth.json` 占位，
///                   那以后再链接就晚了一一成员会以为未登录
/// mcp add         → 由 CLI 自己写 `mcp.json`（格式归它，机制不解释）
/// 失败 → 删目录    → 目录里有 token 明文，不得留残留
/// ```
///
/// **必须在阻塞池里调**（`std::fs` + 一次子进程等待，红线 3）。
pub(super) fn provision_config_dir(
    plan: &ConfigDirPlan,
    program: &str,
    environment: &ProjectEnvironment,
) -> Result<(), AppError> {
    if let Err(err) = provision_inner(plan, program, environment) {
        discard(plan);
        return Err(err);
    }
    Ok(())
}

/// 团队共享区：成员启动**之前**创建（幂等）。
///
/// 目录由 [`crate::common::paths::team_share_dir_under`] 唯一拼装，root 与成员隔离配置
/// 目录同源（组合根传入的 storage 根）—— 成员 env 里的 `NEEKO_TEAM_SHARE_DIR`、管理器
/// 对 artifacts 的路径校验、磁盘上真实创建的目录，三者是同一个字符串。
///
/// 失败即拒绝启动：成员 env 里拿着一个不存在的路径交接，症状是「文件写丢了」而不是
/// 任何报错 —— 那正是交接改引用制要消灭的静默失败形态。
pub(super) fn ensure_share_dir(state_root: &Path, team_id: &str) -> Result<PathBuf, AppError> {
    let dir = crate::common::paths::team_share_dir_under(state_root, team_id);
    std::fs::create_dir_all(&dir).map_err(|err| {
        AppError::Io(format!(
            "cannot create the team share area {}: {err}",
            dir.display()
        ))
    })?;
    Ok(dir)
}

/// [`provision_config_dir`] 的正体（失败后的清理留给调用层）。
fn provision_inner(
    plan: &ConfigDirPlan,
    program: &str,
    environment: &ProjectEnvironment,
) -> Result<(), AppError> {
    std::fs::create_dir_all(&plan.dir).map_err(|err| {
        AppError::Io(format!(
            "cannot create the isolated config directory {}: {err}",
            plan.dir.display()
        ))
    })?;

    // 红线 8：镜像源先规范化（符号链接与 `/var` ↔ `/private/var` 会让“同一个目录”
    // 有两种字符串身份，而下游的链接目标必须是真实路径）。
    let source = canonical_mirror_source(plan, program)?;

    mirror_entries(&plan.dir, &source, plan.mirror)?;
    run_add_command(program, plan, environment)
}

/// 规范化镜像源（红线 8）。
///
/// 两件事必须同时成立：
/// 1. **真实路径**而不是用户给的那个字符串 —— 符号链接（`/var` ↔ `/private/var`）会让
///    “同一个目录”有两种身份，于是隔离目录里的链接指向一个与用户配置不同的名字；
/// 2. **目录缺失即拒绝**：配置目录不存在意味着这台机器上该 CLI 从未初始化过，隔离目录里
///    不会有登录态。起一个未登录的成员在花名册上与正常成员一模一样 —— 那是我们能造出的
///    最糟的失败形态。
pub(super) fn canonical_mirror_source(
    plan: &ConfigDirPlan,
    program: &str,
) -> Result<PathBuf, AppError> {
    std::fs::canonicalize(&plan.mirror_source).map_err(|err| {
        AppError::Unsupported(format!(
            "`{program}` has no user config directory at {} ({err}), so an isolated one could not \
             be populated from it; starting a member there would produce a not-logged-in process",
            plan.mirror_source.display()
        ))
    })
}

/// 把一个已 provision 的隔离目录删掉（失败清理点共用）。
///
/// `remove_dir_all` **不跟随符号链接**（标准库契约）：镜像进去的那些链接会被删掉，
/// 它们指向的用户文件不会被碰。
pub(super) fn discard(plan: &ConfigDirPlan) {
    match std::fs::remove_dir_all(&plan.dir) {
        Ok(()) => log::info!(
            "[agent-team] removed the isolated config directory {}",
            plan.dir.display()
        ),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => log::warn!(
            "[agent-team] could not remove the isolated config directory {}: {err}",
            plan.dir.display()
        ),
    }
}

/// 异步侧的清理入口：fs 操作进阻塞池（红线 3）。
pub(super) async fn discard_config_dir(state: &AppStateWrapper, plan: Option<ConfigDirPlan>) {
    let Some(plan) = plan else { return };
    let _ = state.runtime.spawn_blocking(move || discard(&plan)).await;
}

/// 把用户配置目录里的条目**以符号链接**镜像进隔离目录。
///
/// # 为什么不复制
///
/// 这几项里 `auth.json` 就是凭据。复制会让凭据多出第二份拷贝（第二处泄露面、第二处要
/// 归还的位置）；符号链接只有一份字节，两个目录看到的是同一个文件。
pub(super) fn mirror_entries(dir: &Path, source: &Path, mirror: &[&str]) -> Result<(), AppError> {
    mirror_entries_with(&symlink_entry, dir, source, mirror)
}

/// [`mirror_entries`] 的可注入形式（`link` 供测试模拟不同平台的失败）。
///
/// # Windows 退化策略（只在这里发生）
///
/// Windows 未开开发者模式时建符号链接会 `PermissionDenied`。两道降级：
/// - **文件** → 复制（否则成员拿不到登录态，一个未登录的成员比一个多一份凭据副本更糟）；
/// - **目录** → 跳过并 warn（目录里是扩展/技能等附加物，缺了仍能跑；递归复制一个未知
///   大小的用户目录会带来不可控的耗时与空间）。
pub(super) fn mirror_entries_with(
    link: &dyn Fn(&Path, &Path) -> std::io::Result<()>,
    dir: &Path,
    source: &Path,
    mirror: &[&str],
) -> Result<(), AppError> {
    for entry in mirror {
        let from = source.join(entry);
        // 缺失即跳过：不是每个用户都有 `themes/` / `skills/`。
        if !from.exists() {
            log::info!("[agent-team] {} is missing; not mirrored", from.display());
            continue;
        }
        let to = dir.join(entry);
        // 幂等：目录已 provision 过（重试起进程）就不重复建链。
        if std::fs::symlink_metadata(&to).is_ok() {
            continue;
        }
        match link(&from, &to) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
                if from.is_dir() {
                    log::warn!(
                        "[agent-team] cannot link directory {} (permission denied); skipping it",
                        from.display()
                    );
                } else {
                    // 明确的取舍：未登录的成员比多一份凭据副本更糟（见函数文档）。
                    std::fs::copy(&from, &to).map_err(|err| {
                        AppError::Io(format!(
                            "cannot link or copy {} to {}: {err}",
                            from.display(),
                            to.display()
                        ))
                    })?;
                    log::warn!(
                        "[agent-team] linked a copy of {} (permission denied); the user file is still the only source",
                        from.display()
                    );
                }
            }
            Err(err) => {
                return Err(AppError::Io(format!(
                    "cannot link {} to {}: {err}",
                    from.display(),
                    to.display()
                )))
            }
        }
    }
    Ok(())
}

/// 建一个符号链接（目录与文件都适用）。
///
/// 平台差异只允许出现在 **item 级门控**上（红线 10）：两个完整的函数各一条真实腿。
#[cfg(unix)]
fn symlink_entry(from: &Path, to: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(from, to)
}

/// Windows：目录与文件是两种 API（不区分会得到 `ERROR_INVALID_PARAMETER`）。
#[cfg(windows)]
fn symlink_entry(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::os::windows::fs::symlink_dir(from, to)
    } else {
        std::os::windows::fs::symlink_file(from, to)
    }
}

/// 用该 CLI 自己的 `mcp add` 把 MCP 配置写进隔离目录（红线 1：走 `core::exec`）。
///
/// 非 0 退出即整个 spawn 失败：一个拿不到 MCP 配置的成员会“起得来、永远收不到任务”，
/// 而那种成员在花名册上与正常成员一模一样。
fn run_add_command(
    program: &str,
    plan: &ConfigDirPlan,
    environment: &ProjectEnvironment,
) -> Result<(), AppError> {
    let target = environment.to_exec_target();
    let args: Vec<&str> = plan.add_args.iter().map(String::as_str).collect();
    let env_pairs: Vec<(&str, &str)> = plan
        .add_env
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect();

    let output = exec::collect_blocking_with(
        &target,
        SpawnOptions::new(program, &args).with_env(&env_pairs),
    )
    .map_err(|err| {
        AppError::Terminal(format!(
            "`{program}` could not register the team MCP server: {err}"
        ))
    })?;

    if output.exit_code != 0 {
        // 注意：错误里**不带完整 argv** —— 那里面有凭证明文（header 里的 token）。
        return Err(AppError::Terminal(format!(
            "`{program}` failed to register the team MCP server (exit {}): {}",
            output.exit_code,
            stderr_summary(&output.stderr)
        )));
    }
    Ok(())
}

/// stderr 的一行摘要（错误信息要能读，但不能把整段日志塞进 IPC 载荷）。
pub(super) fn stderr_summary(stderr: &[u8]) -> String {
    const MAX_CHARS: usize = 300;
    let text = String::from_utf8_lossy(stderr);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "no stderr output".to_string();
    }
    let summary: String = trimmed.chars().take(MAX_CHARS).collect();
    if trimmed.chars().count() > MAX_CHARS {
        format!("{summary}…")
    } else {
        summary
    }
}
