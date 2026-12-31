//! Transport-agnostic git operations trait.

use anyhow::Result;
use async_trait::async_trait;

use crate::common::executor::factory::ExecTarget;

use super::options::{GitExecOptions, GitRunHooks};

// ── Trait ──────────────────────────────────────────────────────────────────

/// Transport-agnostic git operations trait.
///
/// Each variant knows how to run git commands in its environment
/// (local subprocess, WSL, or SSH remote).
#[async_trait]
pub trait GitTransport: Send + Sync {
    /// Execute a raw git command, returning stdout.
    async fn run_git(&self, args: &[&str], work_dir: &str) -> Result<String>;

    /// Execute a git command with custom options (env, extra config).
    async fn run_git_opts(
        &self,
        args: &[&str],
        work_dir: &str,
        opts: GitExecOptions<'_>,
    ) -> Result<String>;

    /// [`Self::run_git_opts`] 的流式变体：每个 stdout/stderr 文本块到达时即交给
    /// `hooks.on_output`（Console 可见性用），`hooks.cancel` 触发时杀掉进程树；
    /// 聚合返回值与 `run_git_opts` 一致（取消时返回错误）。
    ///
    /// 默认实现忽略 hooks、退化为聚合调用 —— 测试假实现无需改动；
    /// `ExecTarget` 覆写为 Local / WSL / SSH 三路真实流式与取消。
    async fn run_git_opts_streaming(
        &self,
        args: &[&str],
        work_dir: &str,
        opts: GitExecOptions<'_>,
        _hooks: GitRunHooks,
    ) -> Result<String> {
        self.run_git_opts(args, work_dir, opts).await
    }

    /// Execute a git command with stdin bytes (for credential helpers etc.).
    async fn run_git_with_stdin(
        &self,
        args: &[&str],
        work_dir: &str,
        opts: GitExecOptions<'_>,
        stdin: &[u8],
    ) -> Result<String>;

    /// 执行一段**多命令脚本**（`script` 形态，`command-execution.md` §2），返回原始 stdout。
    ///
    /// # 为什么脚本也属于 transport
    ///
    /// 「把三条 git 命令合并成一次往返」是**跨传输取数**的手段，不是某个调用方的自由发挥：
    /// 它必须与 `run_git` 共享同一套执行细节（shell 选择 / `cd` / 只读 env / 错误分类）。
    /// 若调用方直接调 `core::exec::collect_script`，它就绕过了 transport —— 于是：
    ///
    /// - 测试替身（不接真实主机的 `GitTransport` impl）完全测不到这条路径；
    /// - 「git 怎么跑」的细节出现在 transport 之外，成了第二处事实源。
    ///
    /// 因此脚本入口是 trait 方法，**默认实现返回 `Err`**：不声明支持的 impl 不会被静默
    /// 降级成「看起来成功但拿到空数据」，而是显式报错（与 `open_repo_async` 刻意不给
    /// 默认体的理由同构）。
    ///
    /// # 方言契约：脚本必须是 **POSIX sh**
    ///
    /// 同一段脚本会被两种 shell 执行：Local POSIX 的 `sh -c`（Ubuntu 上就是 **dash**）
    /// 与 WSL / SSH 的 `bash -lc`。因此脚本里只允许 POSIX 构造 —— 典型反例是
    /// `printf '\x1e'`：`\xHH` 是 bash 扩展，dash 会原样输出 4 个字符，脚本于是
    /// 「成功」却不含分隔符（v1.0.15 的 CI 红就是这么来的）。
    ///
    /// 没有 POSIX shell 的平台（Windows Local = `cmd /C`）**必须拒绝**，不能硬跑：
    /// `cmd` 不认 `;` / `printf`，脚本会退化成一条错误命令，而退出码来自末尾的
    /// `|| true` ⇒ 0 —— 静默的成功比失败更难查。
    ///
    /// # Errors
    /// 非零退出、spawn 失败、impl 不支持脚本形态、或本平台无 POSIX shell。
    async fn run_git_script(&self, _script: &str, _work_dir: &str) -> Result<String> {
        anyhow::bail!("git script execution is not supported by this transport")
    }

    /// 同步核心：打开本地 git2 仓库。**只允许**同步上下文或已在阻塞池内的调用方使用（红线 3）——
    /// 异步上下文一律用 [`Self::open_repo_async`]。
    /// Returns None for non-Local transports.
    fn open_repo(&self, path: &str) -> Option<git2::Repository>;

    /// 异步入口：打开本地 git2 仓库，阻塞 fs 隔离到阻塞池（红线 3）。
    ///
    /// **刻意没有默认实现**：默认体只能回落同步核心，于是未来的 transport impl 会「默认阻塞」——
    /// 那正是本契约要消灭的形态。缺实现时编译器直接报错，而不是留下一个假异步。
    async fn open_repo_async(&self, path: &str) -> Option<git2::Repository>;

    /// The execution environment this transport targets.
    ///
    /// 用于**平台相关的路径归一**：清单里回传的工作树路径会被前端拼成 `WorkspaceKey`，
    /// 必须与 `WorkspaceRef::key()` 同形 —— Local 需锚定到文件系统 canonical 形态（符号链接 /
    /// 尾分隔符 / `.` 折叠），WSL / SSH 只能词法归一（远端 Linux 路径绝不能经宿主
    /// `std::path`，见 `common/git/checkout_path.rs`）。
    fn exec_target(&self) -> ExecTarget;

    /// Check if a directory is a git repo.
    async fn is_git_repo(&self, path: &str) -> bool;
}
