// Git operations — info sub-module (split from operations.rs God File).
//
// # 一次往返一份结构
//
// 本模块问 git 的是「仓库的静态结构」（分支清单 / worktree / 远端平台），不是
// 「工作区当前状态」（那是 `status_worker` 的 `WorkStatus`）。两者一致性要求不同：
// 结构信息低频、彼此独立，可以合并成**一次往返**；工作区状态高频、必须内部一致，
// 所以走单条 `status --porcelain=v2 -z --branch`。
//
// 改造前这里是 6 条命令（`is_git_repo` / `rev-parse` / `branch` / `branch -r` /
// `worktree list` / `remote get-url`），现在是：
//
// - **Local**：git2（`open_repo` → `branches` / `worktrees` / `find_remote`），零进程；
// - **WSL / SSH**：一条脚本（`for-each-ref` + `worktree list` + `remote get-url`），一次往返。
//
// 两条路径共用 `parsers::layout` 的解析与去重规则 —— 分支去重曾在此文件与
// `local/branch.rs` 各写一份（逐字重复），那是本模块要消灭的重复形态。

use crate::common::executor::factory::ExecTarget;
use crate::common::git::parsers::layout::{parse_repo_layout_script, BLOCK_SEPARATOR};
use crate::common::git::provider::detect_provider;
use crate::common::git::transport::GitTransport;
use crate::project::types::{GitBranchInfo, GitInfo, GitProvider};
use anyhow::Result;

/// 远端（WSL / SSH）取一次仓库结构的脚本。
///
/// # 方言：POSIX sh（契约见 `GitTransport::run_git_script`）
///
/// 三块用块分隔符分隔（理由见 `parsers::layout` 模块文档：refname 禁止控制字符）。
/// 分隔符从解析侧的 [`BLOCK_SEPARATOR`] **派生**成 POSIX 八进制 —— 同一个字符只有一处
/// 事实源，脚本侧只换编码。**必须**是八进制而不是 `\x1e`：`\xHH` 只有 bash 认，dash
/// （Ubuntu 的 `/bin/sh`，也就是 Local 脚本路径的 shell）会原样输出 4 个字符，脚本于是
/// 「成功」却不含分隔符（v1.0.15 的 CI 就是这样红的）。
///
/// `for-each-ref` 一条命令同时给出当前分支（`*` 标记）、本地分支、远程跟踪分支 ——
/// 原先要 `rev-parse` + `branch` + `branch -r` 三条。
///
/// `worktree list --porcelain` 已含 `HEAD <sha>` 与 `branch refs/heads/<name>`，
/// 因此**不需要**对每个 worktree 再跑 `rev-parse`（那是 N+1）。
///
/// 非仓库 ⇒ `git status`/`for-each-ref` 非零退出 ⇒ `run_script` 上浮错误。
fn repo_layout_script() -> String {
    let sep = format!("\\{:03o}", u32::from(BLOCK_SEPARATOR));
    format!(
        "git for-each-ref --format='%(HEAD)|%(refname)' refs/heads refs/remotes; printf '{sep}'; \
         git worktree list --porcelain; printf '{sep}'; \
         git remote get-url origin 2>/dev/null || true"
    )
}

/// 取一次仓库结构（Local 走 git2，WSL / SSH 走脚本）。
///
/// `work_dir` 已由调用方保证是仓库（`get_git_info` 的 `Ok(None)` 判定在其之前）。
async fn load_repo_layout(
    transport: &dyn GitTransport,
    work_dir: &str,
) -> Result<crate::common::git::parsers::layout::RepoLayout> {
    let target = transport.exec_target();

    // Local：git2 取数（零进程）。`open_repo_async` 已把阻塞 fs 隔离到阻塞池（红线 3）。
    if matches!(target, ExecTarget::Local) {
        if let Some(repo) = transport.open_repo_async(work_dir).await {
            let work_dir_owned = work_dir.to_string();
            return tokio::task::spawn_blocking(move || {
                let branch_info = crate::common::git::local::get_git_branch_info_from_repo(&repo)?;
                let provider = repo
                    .find_remote("origin")
                    .ok()
                    .and_then(|r| r.url().map(|u| u.to_string()))
                    .map(|u| detect_provider(&u))
                    .unwrap_or(GitProvider::Unknown);
                Ok(crate::common::git::parsers::layout::RepoLayout {
                    current_branch: branch_info.current_branch,
                    branches: branch_info.branches,
                    worktrees: branch_info.worktrees,
                    provider,
                })
            })
            .await
            .map_err(|e| anyhow::anyhow!("repo layout task failed for {work_dir_owned}: {e}"))?;
        }
    }

    // WSL / SSH：一次往返。脚本经 **transport**（不是直接调 exec）——
    // 这样测试替身能覆盖这条路径，且「git 怎么跑」只有 transport 一处事实源。
    let output = transport
        .run_git_script(&repo_layout_script(), work_dir)
        .await?;
    parse_repo_layout_script(&output, &target).ok_or_else(|| {
        // 协议不匹配时把「期望」和「实际」一起报出来：只说 unexpected output 的话，
        // 下一次还是得靠复现 shell 才知道分隔符没吐出来。
        anyhow::anyhow!(
            "git repo layout script produced no block separator (U+001E) for {work_dir} — \
             the shell did not expand `printf '\\{:03o}'` (POSIX octal, not `\\x1e`); \
             output starts with {:?}",
            u32::from(BLOCK_SEPARATOR),
            output.chars().take(120).collect::<String>()
        )
    })
}

/// 经 transport（shell / git2）查询仓库信息：分支 + provider 检测，三端一致。
pub async fn get_git_info_shell(transport: &dyn GitTransport, work_dir: &str) -> Result<GitInfo> {
    let layout = load_repo_layout(transport, work_dir).await?;
    Ok(GitInfo {
        current_branch: layout.current_branch,
        branches: layout.branches,
        worktrees: layout.worktrees,
        git_provider: layout.provider,
    })
}

/// Get git branch info using shell commands
pub async fn get_git_branch_info_shell(
    transport: &dyn GitTransport,
    work_dir: &str,
) -> Result<GitBranchInfo> {
    let layout = load_repo_layout(transport, work_dir).await?;
    Ok(GitBranchInfo {
        current_branch: layout.current_branch,
        branches: layout.branches,
        worktrees: layout.worktrees,
    })
}

/// 查询仓库信息：本地可开 repo 时走 git2 快路径，否则回落 shell 实现。
///
/// `Ok(None)` = **这个目录不是 git 仓库** —— 那是一个合法答案，不是错误。
///
/// 用返回值而不是 `Err` 表达它，是因为调用方对它的处理与「查询失败」完全不同：
/// 不是仓库 ⇒ 项目保持 `git_info: null`（卡片不显示分支），**不记错误、不重试**；
/// 查询失败 ⇒ 才是需要暴露的异常。把它编码成错误（历史形态是 `AppError::Unknown`）
/// 会让「添加一个非 git 的远程目录」在控制台留下一条看起来像故障的红字。
///
/// 判据必须走 transport（`is_git_repo`），不能用宿主文件系统探测 —— 后者对 WSL / SSH
/// 路径必然误判（见 [`crate::common::git::transport::ensure_git_repo`]）。
pub async fn get_git_info(transport: &dyn GitTransport, work_dir: &str) -> Result<Option<GitInfo>> {
    if !transport.is_git_repo(work_dir).await {
        return Ok(None);
    }
    get_git_info_shell(transport, work_dir).await.map(Some)
}

/// Get git branch info. Uses git2 for local transports, shell fallback otherwise.
pub async fn get_git_branch_info(
    transport: &dyn GitTransport,
    work_dir: &str,
) -> Result<GitBranchInfo> {
    // 跨传输守卫：宿主文件系统探测对 WSL / SSH 路径必然误判（见 `ensure_git_repo`）。
    crate::common::git::transport::ensure_git_repo(transport, work_dir).await?;
    get_git_branch_info_shell(transport, work_dir).await
}

#[cfg(test)]
mod tests;
