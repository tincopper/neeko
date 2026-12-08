// Git operations — files sub-module (split from operations.rs God File).

use crate::common::git::transport::GitTransport;
use crate::project::types::FileChange;
use anyhow::Result;

/// 计算某Workspace的 status：**porcelain 单一引擎**（三端一致）。
///
/// 取代旧的 `get_worktree_changed_files`（libgit2 一套 + CLI 一套）：双引擎除维护成本外，
/// 更致命的是词表与语义不一致（`renamed_from` 在 libgit2 分支恒 `None`），且 libgit2
/// 分支**没有 version 语义**，读接口只能返回 `version: 0` 让前端「恒放行」—— 于是任何
/// 一次 pull 都能覆盖任何时刻的 push 快照。
///
/// 行数（additions/deletions）不在本函数职责内：由 `get_changed_files_diff_stats`
/// 按需拉取（G4，status 主链路保持单次 porcelain）。
pub async fn status_porcelain(
    transport: &dyn GitTransport,
    work_dir: &str,
) -> Result<(Vec<FileChange>, String)> {
    // 一次读取给出 entries + branch（+ ahead/behind，本函数不用）。
    //
    // 「是不是仓库」不再单独探测：`status --porcelain=v2` 在非仓库时以 exit 128 退出，
    // 该错误由 `run_git` 原样上浮 —— 那是「问一次 git 给状态，它拒绍回答」的同一个答案，
    // 多问一次 `is_git_repo` 只是把已回答的问题再问一遍（每条链路各一次，共 3 次往返）。
    let output = transport
        .run_git(&["status", "--porcelain=v2", "-z", "--branch"], work_dir)
        .await?;
    let status = crate::common::git::parsers::parse_work_status_v2(output.as_bytes())
        .ok_or_else(|| anyhow::anyhow!("empty git status output for {work_dir}"))?;
    Ok((status.entries, status.branch))
}

/// List untracked files under `dir_path`, expanding a collapsed untracked-dir
/// entry from `get_worktree_changed_files` (changes list shows `dir/` as a single
/// row; the UI expands it on demand). `git ls-files --others --exclude-standard`
/// respects .gitignore and works for all transports; result is capped to guard
/// IPC size on huge untracked directories (公理：随输入规模增长的结构必须有界).
pub async fn get_untracked_files(
    transport: &dyn GitTransport,
    worktree_path: &str,
    dir_path: &str,
) -> Result<Vec<String>> {
    const MAX_UNTRACKED_FILES: usize = 500;
    let dir = dir_path.trim_end_matches('/');
    if dir.is_empty() {
        return Ok(Vec::new());
    }
    let output = transport
        .run_git(
            // -z：NUL 分隔且 git **不做 C 转义**。文本形态下含非 ASCII 的名字会被转成
            // `"test/\346\265\213\350\257\225.txt"`（core.quotePath 默认开启），
            // 直接进 UI 就是乱码、拿它当 pathspec 也找不到目录。
            &[
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
                "--",
                dir,
            ],
            worktree_path,
        )
        .await?;
    // -z 形态下路径是原样字节：不做 trim（文件名可以合法地含首尾空格），只丢弃
    // 末尾 NUL 切出的空片段。
    let mut entries: Vec<String> = output
        .split('\0')
        .filter(|entry| !entry.is_empty())
        .map(str::to_string)
        .collect();
    if entries.len() > MAX_UNTRACKED_FILES {
        // 与 local.rs MAX_CHANGED_FILES 截断惯例一致：超限必须留痕，避免静默丢数据
        ::log::warn!(
            "get_untracked_files({}) exceeded cap: {} entries truncated to {}",
            dir,
            entries.len(),
            MAX_UNTRACKED_FILES
        );
        entries.truncate(MAX_UNTRACKED_FILES);
    }
    Ok(entries)
}

/// Get changed files diff stats (additions/deletions).
/// Uses git2 for local transports, local shell fallback otherwise.
pub async fn get_recent_commit_messages(
    transport: &dyn GitTransport,
    work_dir: &str,
    count: usize,
) -> Result<Vec<String>> {
    let count_str = format!("-{}", count);
    let output = transport
        .run_git(&["log", count_str.as_str(), "--format=%s"], work_dir)
        .await?;
    let messages: Vec<String> = output
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    Ok(messages)
}
