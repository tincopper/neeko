// Git operations — worktree sub-module (split from operations.rs God File).

use super::invalidate_caches;
use crate::common::executor::factory::ExecTarget;
use crate::common::git::transport::{ErrorKind, GitExecError, GitTransport};
use crate::project::types::Worktree;
use anyhow::Result;

/// `git worktree remove` 对「该路径不在登记表里」的唯一失败文案（git 2.54 实测）。
///
/// **为什么靠文本**：这条与「主工作树」(`is a main working tree`)、「验证失败」
/// (`validation failed, cannot remove working tree`) 的退出码**同为 128**（都走 `die()`
/// 路径），确定性字段区分不了 —— 与 `has_head` 的 exit-1 场景不同（见
/// `.trellis/spec/backend/git-domain.md` §11 的例外说明）。
const NOT_A_WORKING_TREE: &str = "is not a working tree";

/// 移除指定 linked worktree（幂等）。
///
/// **幂等是契约，不是兜底**：工作树行的来源是 `git worktree list`，一个已经不在登记表里的
/// 路径 ⇒ 目标状态已达成。最常见的现场是「命令超时了但删除其实跑完」（墙钟只停止等待、
/// 不杀进程，见 `transport::run_spawn_streaming`）：用户重试时 git 只能说
/// `fatal: '<path>' is not a working tree`，把它当失败就是对着一个已经完成的删除报错，
/// 并连带跳过 `release_workspace` / 刷新主仓（调用方的成功收尾）。
///
/// 真错误必须继续上抛：主工作树、验证失败、非仓库（见 `remove_tests`）。
pub async fn remove_worktree(
    transport: &dyn GitTransport,
    work_dir: &str,
    worktree_path: &str,
) -> Result<()> {
    match transport
        .run_git(&["worktree", "remove", "--force", worktree_path], work_dir)
        .await
    {
        Ok(_) => {}
        Err(e) if is_already_unregistered(&e) => {}
        Err(e) => return Err(e),
    }
    invalidate_caches(work_dir);
    invalidate_caches(worktree_path);
    Ok(())
}

/// 该失败是否等价于「这个路径本来就不是（已登记的）工作树」。
///
/// 收紧到 `ErrorKind::Other`：一旦 git 把它归成认证 / 网络类，就不是本函数的语义。
fn is_already_unregistered(err: &anyhow::Error) -> bool {
    err.downcast_ref::<GitExecError>()
        .is_some_and(|e| e.kind == ErrorKind::Other && e.stderr.contains(NOT_A_WORKING_TREE))
}

/// Rename a worktree: `git worktree move <old_path> <new_path>`
pub async fn rename_worktree(
    transport: &dyn GitTransport,
    work_dir: &str,
    old_path: &str,
    new_path: &str,
) -> Result<()> {
    transport
        .run_git(&["worktree", "move", old_path, new_path], work_dir)
        .await?;
    invalidate_caches(work_dir);
    invalidate_caches(old_path);
    invalidate_caches(new_path);
    Ok(())
}

/// Check if a worktree is dirty: `git status --porcelain` returns output
pub async fn is_worktree_dirty(transport: &dyn GitTransport, worktree_path: &str) -> Result<bool> {
    let output = transport
        .run_git(&["status", "--porcelain"], worktree_path)
        .await?;
    Ok(!output.trim().is_empty())
}

/// Create a worktree: `git worktree add <path> <branch>`
pub async fn create_worktree(
    transport: &dyn GitTransport,
    work_dir: &str,
    worktree_path: &str,
    branch_name: &str,
    new_branch: bool,
) -> Result<()> {
    let mut args = vec!["worktree", "add"];
    if new_branch {
        args.push("-b");
        args.push(branch_name);
    }
    args.push(worktree_path);
    if !new_branch {
        args.push(branch_name);
    }
    transport.run_git(&args, work_dir).await?;
    invalidate_caches(work_dir);
    invalidate_caches(worktree_path);
    Ok(())
}

/// Get default branch: `git remote show origin | grep HEAD`
pub async fn default_branch(transport: &dyn GitTransport, work_dir: &str) -> Result<String> {
    let output = transport
        .run_git(&["remote", "show", "origin"], work_dir)
        .await?;
    for line in output.lines() {
        if let Some(branch) = line.trim().strip_prefix("HEAD branch: ") {
            return Ok(branch.to_string());
        }
    }
    let output = transport
        .run_git(&["rev-parse", "--abbrev-ref", "origin/HEAD"], work_dir)
        .await?;
    let branch = output
        .trim()
        .strip_prefix("origin/")
        .unwrap_or(output.trim());
    Ok(branch.to_string())
}

// ─── Worktree list ───────────────────────────────────────────────────────────

/// Linked worktree 清单（`git worktree list --porcelain`，**已剔除主工作树**）。
///
/// **归一即产出**：条目 `path` 是身份渲染（见 [`parse_worktree_list`]）—— 前端据此拼
/// `WorkspaceKey`，会话列表也据它判定「会话属于哪个单元」，必须与 `WorkspaceRef::key()` 同形。
///
/// 主工作树恒为 porcelain 输出的首项（git-worktree(1) 契约，2.54 实测），故此处直接剔除：
/// 两个调用方（git info / 会话单元归属）要的都是 linked 部分。
pub async fn list_worktrees(transport: &dyn GitTransport, work_dir: &str) -> Result<Vec<Worktree>> {
    let output = transport
        .run_git(&["worktree", "list", "--porcelain"], work_dir)
        .await?;
    let target = transport.exec_target();
    // 每条目的归一含 `exists` / `canonicalize`（阻塞 fs）⇒ 整份清单在**一次** `spawn_blocking`
    // 内解析（红线 3）：逐条 hop 会把线程池往返乘以条目数，且让清单内部来自不同时刻的 fs 视图。
    let mut worktrees = tokio::task::spawn_blocking(move || parse_worktree_list(&output, &target))
        .await
        .map_err(|e| anyhow::anyhow!("worktree list parsing task failed: {e}"))?;
    if !worktrees.is_empty() {
        worktrees.remove(0);
    }
    Ok(worktrees)
}

/// 项目内 linked worktree 的根清单（身份渲染）。
///
/// **为什么需要它**：单元归属 = 「包含它且最深的那个单元根」（见
/// [`crate::common::git::unit_scope`]）。主工作树与 linked worktree 的根**默认互不包含**
/// （Neeko 默认把 worktree 建在项目根之外，`~/.neeko/worktrees/<name>`，见
/// `common/git/path_guard.rs`），此时前缀判定恰好够用；但两种合法布局会让根重叠 ——
/// 用户约定建在仓内（`<project>/.worktrees/<name>`）与 worktree 里再开 worktree。
/// 重叠时没有这份兄弟清单，主仓单元会把 worktree 的会话一并命中，而续写通道却建立在
/// 调用方当前单元（cwd 与 agent 原生会话 origin 不一致）。
pub async fn list_linked_worktree_roots(
    transport: &dyn GitTransport,
    work_dir: &str,
) -> Result<Vec<String>> {
    Ok(list_worktrees(transport, work_dir)
        .await?
        .into_iter()
        .map(|wt| wt.path)
        .collect())
}

/// 解析 `git worktree list --porcelain` 为权威 worktree 清单（**含主工作树**）。
///
/// # 唯一实现
///
/// 解析与归一都走 [`crate::common::git::parsers::layout`]：`parse_worktree_porcelain`
/// 负责记录切分（含 `refs/heads/` 剥前缀、`detached` 行），`normalize_worktrees`
/// 负责**路径身份归一**（红线 12）。本函数只做一件事：把 layout 的「剔除主工作树」
/// 语义还原回来（它的两个调用方中，`list_worktrees` 要剔除、本函数要保留）。
///
/// 改造前这里有第三份 worktree 解析实现（另两份在 `local/worktree.rs` 与
/// `parsers/layout.rs`），各带一份归一 —— 同一契约三处维护。
///
/// **调用方必须已在阻塞池内**：`CheckoutPath::resolve` 对 Local 走 `canonicalize`（红线 3）。
pub(crate) fn parse_worktree_list(output: &str, target: &ExecTarget) -> Vec<Worktree> {
    let mut all = crate::common::git::parsers::layout::parse_worktree_porcelain(output);
    // layout 的契约是「剔除主工作树」，但本函数需要完整清单：把首项补回来。
    // 与其在 layout 里加一个开关（两份语义混在一个函数里），不如在这里显式重建 ——
    // 主工作树恒为首项（git-worktree(1)），它的原始路径就是输出里的第一个 `worktree` 行。
    if let Some(first) = output
        .lines()
        .find_map(|line| line.strip_prefix("worktree ").map(str::to_string))
    {
        let head = output
            .lines()
            .find_map(|line| line.strip_prefix("HEAD ").map(|h| h.trim().to_string()))
            .unwrap_or_default();
        let branch = output
            .lines()
            .find_map(|line| line.strip_prefix("branch ").map(str::trim))
            .and_then(|r| r.strip_prefix("refs/heads/"))
            .map(str::to_string)
            .unwrap_or_else(|| {
                crate::common::git::parsers::branch_name::normalize_current_branch("(detached)")
            });
        all.insert(
            0,
            crate::common::git::parsers::layout::RawWorktree {
                raw_path: first,
                branch,
                head,
            },
        );
    }
    crate::common::git::parsers::layout::normalize_worktrees(target, all)
}

#[cfg(test)]
mod remove_tests;

#[cfg(test)]
mod tests;
