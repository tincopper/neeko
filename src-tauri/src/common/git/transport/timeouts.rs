//! Git 子进程超时策略与交互提示环境变量。

use std::time::Duration;

// ── Timeouts ───────────────────────────────────────────────────────────────

/// Timeout for local (non-network) git commands.
pub(crate) const LOCAL_GIT_TIMEOUT: Duration = Duration::from_secs(30);

/// Wall-clock bound for a git command; `None` = unbounded.
///
/// 长操作（push / fetch / pull / commit）的耗时由 hook 与网络决定、**没有上界** ——
/// 墙钟兜它们只会把「正常慢」误判成失败（2026-10-01 的 push 事故：pre-push 跑测试约
/// 3 分钟，30s 上限先弹失败）。挂死防护走取消通道，而不是把上限调大。
/// 读类命令保留上界：一个卡住的轮询不应占死调用方。策略与依据见
/// `.trellis/spec/backend/git-domain.md`「长操作超时策略」。
#[must_use]
pub(crate) fn git_command_timeout(args: &[&str]) -> Option<Duration> {
    match args.first().copied() {
        Some("push" | "fetch" | "pull" | "commit") => None,
        // `worktree add` / `worktree remove` 的耗时由**文件系统规模**决定：大工作树的 checkout
        // 与递归删除都是分钟级、无上界 —— 判据同 push/fetch，故同样不设墙钟。
        // 这里设墙钟的后果有实测形态：超时只停止等待、**不杀进程** ⇒ 删除在墙钟之后跑完，
        // 而 UI 已经报了「失败」（2026-11-20 `multi-agent` 事故，58G 级工作树）。
        // 元数据类子命令（`list` / `prune` / `lock` …）不碰工作树内容，仍保留上界：
        // `ProjectScope::resolve` 依赖 `worktree list`，卡住的轮询不应占死调用方。
        Some("worktree") => match args.get(1).copied() {
            Some("add" | "remove") => None,
            _ => Some(LOCAL_GIT_TIMEOUT),
        },
        _ => Some(LOCAL_GIT_TIMEOUT),
    }
}

/// Terminal prompt disabled — all git subprocesses avoid hanging on interactive input.
pub(crate) const GIT_TERMINAL_PROMPT: &str = "0";
