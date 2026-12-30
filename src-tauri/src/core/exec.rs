//! Cross-environment command execution facade.
//!
//! Business code should prefer this module over legacy
//! `crate::common::utils::command` helpers or constructing
//! environment-specific shells by hand. All runs go through
//! [`crate::common::executor`].
//!
//! **Existence checks and runs must use the project environment**
//! ([`crate::core::project::ProjectEnvironment`] / [`ExecTarget`]), not the host alone — agents and
//! tools for WSL/SSH projects live in those environments.

use crate::common::executor::factory::{create_executor, ExecTarget};
use crate::common::executor::with_default_env;
use crate::common::executor::{
    collect_child_output, collect_child_output_stdin_cancellable, ExecChild, ExecError, ExecOutput,
    ScriptOptions, SpawnOptions,
};
use crate::core::exec_env;

/// Run a command on `target` and return UTF-8 stdout on success.
pub async fn run(target: &ExecTarget, cmd: &str, args: &[&str]) -> Result<String, ExecError> {
    let output = collect(target, cmd, args, None).await?;
    if output.exit_code == 0 {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(ExecError::CommandFailed {
            code: output.exit_code,
            stdout: output.stdout,
            stderr: output.stderr,
        })
    }
}

/// `spawn` 的可选参数 bundle。
///
/// 为什么不直接加位置参数：三个可选项里两个的常态值是 `None` / 空 slice，
/// `spawn(t, c, a, None, &[], true)` 读不出哪个是哪个；而且每加一个可选项
/// 都要改所有调用点。让调用点只写它关心的：`SpawnSpec::new().with_env(&env)`。
#[derive(Default, Clone, Copy)]
pub struct SpawnSpec<'a> {
    /// 工作目录。`None` = 执行环境默认。
    pub cwd: Option<&'a str>,
    /// 额外环境变量（追加，**不替换**继承）。
    pub env: &'a [(&'a str, &'a str)],
    /// 是否连后代一起杀。默认 `false` —— 显式优于隐式：让调用方必须思考
    /// 进程组语义，而不是跟着 facade 的默认值漂。
    pub kill_tree: bool,
}

impl<'a> SpawnSpec<'a> {
    /// 全默认值：无目录、无额外环境变量、不带进程组清理。
    #[must_use]
    pub const fn new() -> Self {
        Self {
            cwd: None,
            env: &[],
            kill_tree: false,
        }
    }

    /// 指定工作目录（`None` 保持执行环境默认）。
    #[must_use]
    pub const fn with_cwd(mut self, cwd: Option<&'a str>) -> Self {
        self.cwd = cwd;
        self
    }

    /// 追加环境变量（不替换继承的父进程环境）。
    #[must_use]
    pub const fn with_env(mut self, env: &'a [(&'a str, &'a str)]) -> Self {
        self.env = env;
        self
    }

    /// 连后代一起清理（包装器脚本 → 服务进程时必须开）。
    #[must_use]
    pub const fn kill_tree(mut self) -> Self {
        self.kill_tree = true;
        self
    }
}

/// Spawn a long-lived process (stdio pipes) on `target` —— **唯一** spawn 入口。
///
/// 目录、环境变量、进程组语义全部走 [`SpawnSpec`]。
///
/// 受管长驻进程（LSP 服务器 / DAP adapter / chat adapter）应显式
/// `.kill_tree()`：它们的形态多为包装器脚本 + 服务进程，`kill()` 必须能连带
/// 清理后代，否则孤儿持锁。短命令走 `collect*`，不带该语义。
pub async fn spawn(
    target: &ExecTarget,
    cmd: &str,
    args: &[&str],
    spec: SpawnSpec<'_>,
) -> Result<ExecChild, ExecError> {
    spawn_target(
        target,
        SpawnOptions::new(cmd, args)
            .with_current_dir_if(spec.cwd)
            .with_env(spec.env)
            .with_kill_tree_if(spec.kill_tree),
    )
    .await
}

/// 一次性 headless 执行：把 `stdin_data` 送给子进程并收集 stdout/stderr/退出码；
/// `cancel` 完成时杀掉子进程树并有界返回 [`ExecError::Killed`]。
///
/// `kill_tree` 恒为 `true`：headless agent 常有包装器脚本 + 子进程，取消时不能留孤儿。
pub async fn run_stdin_cancellable(
    target: &ExecTarget,
    cmd: &str,
    args: &[&str],
    spec: SpawnSpec<'_>,
    stdin_data: &[u8],
    cancel: impl std::future::Future<Output = ()> + Send,
) -> Result<ExecOutput, ExecError> {
    let child = spawn(
        target,
        cmd,
        args,
        SpawnSpec {
            kill_tree: true,
            ..spec
        },
    )
    .await?;
    collect_child_output_stdin_cancellable(child, stdin_data.to_vec(), cancel).await
}

/// Collect raw stdout/stderr/exit code (including non-zero exits).
///
/// `current_dir` 与 [`spawn_with`] 同义：`None` 用执行环境默认目录，`Some(dir)`
/// 在该目录下运行。短命令**不**改进程组（不带 `kill_tree`）——只有长驻受管进程
/// 才走 [`spawn`] / [`spawn_with`] 建立自组、支持树杀。
pub async fn collect(
    target: &ExecTarget,
    cmd: &str,
    args: &[&str],
    current_dir: Option<&str>,
) -> Result<ExecOutput, ExecError> {
    collect_core(
        target,
        SpawnOptions::new(cmd, args).with_current_dir_if(current_dir),
    )
    .await
}

/// [`collect`] 的完整形态：目录 + 环境变量一次给全（async 侧对应 [`collect_blocking_with`]）。
///
/// 与 `collect` 是同一个实现（`collect_core`）的两个入口 —— 差别只在能不能带 `env`。
/// 需要注入环境变量（夹具的密闭配置环境、代理变量）时用此入口，不要为此改用阻塞桥。
pub async fn collect_with(
    target: &ExecTarget,
    opts: SpawnOptions<'_>,
) -> Result<ExecOutput, ExecError> {
    collect_core(target, opts).await
}

/// 在目标环境用**该环境的 shell** 执行一段脚本（script 形态）。
///
/// 调用方只给脚本，不给 shell 程序名、不拼 `cd`/`VAR=v` 前缀：「怎么跑」由 executor
/// 决定（Local `cmd /C` / `sh -c`；WSL / SSH 登录 `bash -lc`）。
///
/// 仅在确有管道 / 重定向 / heredoc / 用户给定的命令串时使用；命令与参数可枚举时用
/// [`collect`]（argv 形态）—— 两者都不让业务层感知 shell（红线 2）。
///
/// # Errors
/// spawn 失败、采集失败、或 shell 无法启动时返回 [`ExecError`]；脚本非零退出**不**报错，
/// 由返回的 [`ExecOutput::exit_code`] 表达（与 [`collect`] 一致）。
pub async fn collect_script(
    target: &ExecTarget,
    script: &str,
    current_dir: Option<&str>,
    env: &[(&str, &str)],
) -> Result<ExecOutput, ExecError> {
    let child = create_executor(target)
        .spawn_script(
            ScriptOptions::new(script)
                .with_current_dir_if(current_dir)
                .with_env(env),
        )
        .await?;
    collect_child_output(child).await
}

/// Spawn a long-lived **shell script** (stdio pipes) on `target`.
///
/// shell 选择同样由 executor 决定；`kill_tree` 恒开 —— 它面向受管长驻进程
/// （DAP 调试目标等），`kill()` 必须能连带清理后代。短命令脚本走 [`collect_script`]。
pub async fn spawn_script(
    target: &ExecTarget,
    script: &str,
    current_dir: Option<&str>,
) -> Result<ExecChild, ExecError> {
    create_executor(target)
        .spawn_script(
            ScriptOptions::new(script)
                .with_current_dir_if(current_dir)
                .with_kill_tree(),
        )
        .await
}

/// [`collect_script`] 的便捷包装：成功返回**去除首尾空白**的 stdout。
///
/// 成功判定为 `exit_code == 0`；非零退出返回 [`ExecError::CommandFailed`]（保留原始
/// stdout / stderr / 退出码），与 [`run`] 的失败语义一致。
///
/// # Errors
/// 同 [`collect_script`]；另在非零退出时返回 [`ExecError::CommandFailed`]。
pub async fn run_script(target: &ExecTarget, script: &str) -> Result<String, ExecError> {
    let output = collect_script(target, script, None, &[]).await?;
    if output.exit_code == 0 {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err(ExecError::CommandFailed {
            code: output.exit_code,
            stdout: output.stdout,
            stderr: output.stderr,
        })
    }
}

/// Whether `cmd` exists in the target environment's user tool PATH.
///
/// * Local: host process PATH (after [`exec_env::init_host_user_path`]).
/// * WSL/SSH: `command -v` via the executor (login-shell wrapped).
pub async fn command_exists(target: &ExecTarget, cmd: &str) -> bool {
    match target {
        ExecTarget::Local => exec_env::local_command_exists(cmd),
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            // `command -v` 是 shell builtin，故走 script 形态；shell 选择由执行层承担。
            // `cmd` 是受信的静态命令名（调用方传字面量），直接内插；若将来透传用户输入，
            // 必须先做白名单校验 / 转义。
            match run_script(target, &format!("command -v {cmd}")).await {
                Ok(out) => !out.is_empty(),
                Err(_) => false,
            }
        }
    }
}

/// Blocking wrapper for sync call sites (e.g. LSP session setup on a
/// `spawn_blocking` worker). Prefer the async [`command_exists`] in async code.
///
/// Safe to call from `spawn_blocking` or dedicated OS threads (no current
/// Tokio handle required). Must NOT be called from an async driver thread —
/// use the async [`command_exists`] there.
#[must_use]
#[track_caller]
pub fn command_exists_blocking(target: &ExecTarget, cmd: &str) -> bool {
    match target {
        ExecTarget::Local => exec_env::local_command_exists(cmd),
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            block_on_sync("command_exists_blocking", command_exists(target, cmd)).unwrap_or(false)
        }
    }
}

/// 采集系列的**单一实现核心**：spawn + 并发抽干双流。
///
/// [`collect`] / [`collect_blocking`] / [`collect_blocking_with`] 全部汇入此处，
/// 彼此只在「是否同步桥」「是否带 cwd/env」上有别。
/// 唯一 spawn 入口：`git` 命令补上**只读环境默认值**后交给执行器。
///
/// 为什么在这里：`git status` 会 refresh index（读路径的写副作用，与 IDE / 用户 git 争
/// `.git/index.lock`）。若要求每个调用点自己传 opts，必然遗漏（2026-09-24 的漏点是
/// `operations/info.rs` / `worktree.rs`）；收敛到此入口后，新增调用默认即正确。
/// 依据与取舍见 [`crate::common::executor::with_default_env`]。
///
/// 注：WSL/SSH 的 git 调用不走这里 —— 它们由 `common::git::transport` 把 env 渲染成远端
/// shell 前缀（同样默认注入）。
async fn spawn_target(target: &ExecTarget, opts: SpawnOptions<'_>) -> Result<ExecChild, ExecError> {
    // 默认 env 只对 **Local** 生效：WSL/SSH 的 env 设在本地 `wsl.exe`/`ssh` 进程上，
    // 无法穿透到远端进程（远端 git 的只读语义由 `common::git::transport` 渲染成
    // shell 前缀承担，见 `common::git::remote` 同理）。此处显式限定目标，避免
    // 「看着注入了、其实对远端无效」的平台盲区。
    if !matches!(target, ExecTarget::Local) {
        return create_executor(target).spawn_with(opts).await;
    }
    let merged_env = with_default_env(opts.cmd, opts.env);
    let opts = SpawnOptions {
        cmd: opts.cmd,
        args: opts.args,
        current_dir: opts.current_dir,
        env: &merged_env,
        kill_tree: opts.kill_tree,
    };
    create_executor(target).spawn_with(opts).await
}

async fn collect_core(
    target: &ExecTarget,
    opts: SpawnOptions<'_>,
) -> Result<ExecOutput, ExecError> {
    let child = spawn_target(target, opts).await?;
    collect_child_output(child).await
}

/// 同步桥：把 async `future` 驱动到完成，**任何上下文都不 panic**。
///
/// 由 [`collect_blocking`] / [`collect_blocking_with`] /
/// [`command_exists_blocking`] / [`spawn_detached`] 共用 —— 这些同步入口服务于
/// 真同步调用方（独立 OS 线程、`spawn_blocking` 闭包、同步 `#[tauri::command]`）。
///
/// 两条路径，**都自建临时 current_thread runtime**（绝不借用调用方 runtime）：
///
/// * 无 runtime 上下文（OS 线程 / 同步命令）：本线程直接跑，零额外线程。
/// * 已在 runtime 内（`spawn_blocking` / async driver 线程）：本线程禁止 `block_on`
///   （tokio 会拒绝），改在**独立 OS 线程**上跑；`thread::scope` 保留非 `'static`
///   借用。该场景是性能反模式，故 `log::warn!` 记录调用点，而不是 panic。
///
/// `#[track_caller]` + `op`：warn 同时给出**具体桥函数**与**实际调用点**。
#[track_caller]
fn block_on_sync<T: Send>(
    op: &str,
    future: impl std::future::Future<Output = T> + Send,
) -> Result<T, ExecError> {
    let caller = std::panic::Location::caller();
    match tokio::runtime::Handle::try_current() {
        Err(_) => Ok(build_temp_runtime(op)?.block_on(future)),
        Ok(_) => {
            log::warn!(
                "[exec] {op} called from within a runtime context ({caller}); \
                 running it on a dedicated OS thread instead. Use the async variants \
                 (run / collect / command_exists) from async code."
            );
            block_on_own_thread(op, future)
        }
    }
}

/// 建临时 current_thread runtime（`enable_all` 以满足 process / IO driver）。
fn build_temp_runtime(op: &str) -> Result<tokio::runtime::Runtime, ExecError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| {
            log::warn!("[exec] failed to build temp runtime for {op}: {e}");
            ExecError::InvalidConfig(format!("failed to build temporary runtime: {e}"))
        })
}

/// 在独立 OS 线程上用自有 runtime 跑 `future`（`thread::scope` 允许借用非 `'static`）。
fn block_on_own_thread<T: Send>(
    op: &str,
    future: impl std::future::Future<Output = T> + Send,
) -> Result<T, ExecError> {
    std::thread::scope(|scope| {
        let handle = scope.spawn(move || -> Result<T, ExecError> {
            Ok(build_temp_runtime(op)?.block_on(future))
        });
        match handle.join() {
            Ok(result) => result,
            // future 自身的 panic 原样透传（不吞真实 bug）。
            Err(payload) => std::panic::resume_unwind(payload),
        }
    })
}

/// Blocking [`collect`] for sync call sites (no cwd/env).
///
/// [`collect_blocking_with`] 的便捷形式——同一实现的两种入口。返回原始
/// stdout/stderr/exit code（含非零退出）。
///
/// 任何线程都可调用（见 [`block_on_sync`]，不会 panic）；但推荐在独立 worker
/// 线程 / 同步 Tauri 命令中调用 —— 在 async driver 线程调用会额外起一个 OS
/// 线程（性能反模式），async 路径请直接用 [`collect`]。
#[track_caller]
pub fn collect_blocking(
    target: &ExecTarget,
    cmd: &str,
    args: &[&str],
) -> Result<ExecOutput, ExecError> {
    collect_blocking_with(target, SpawnOptions::new(cmd, args))
}

/// Blocking [`collect`] with full [`SpawnOptions`] (working directory + env).
///
/// 需要注入 `env`（如 `git` 的代理变量）或组合 cwd + env 时用此入口。
#[track_caller]
pub fn collect_blocking_with(
    target: &ExecTarget,
    opts: SpawnOptions<'_>,
) -> Result<ExecOutput, ExecError> {
    block_on_sync("collect_blocking_with", collect_core(target, opts))?
}

/// Blocking, fire-and-forget launch of a GUI / long-lived process (IDE,
/// default browser, `wsl.exe`, …). The child keeps running after this returns;
/// stdio is nulled and the process is detached (Unix process group / Windows
/// `DETACHED_PROCESS`).
#[track_caller]
pub fn spawn_detached(target: &ExecTarget, cmd: &str, args: &[&str]) -> Result<(), ExecError> {
    let opts = SpawnOptions::new(cmd, args);
    block_on_sync("spawn_detached", async move {
        let executor = create_executor(target);
        executor.spawn_detached(opts.cmd, opts.args).await
    })?
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    /// **合并的直接理由**：合并前没有「cwd + env 同时传」的入口。
    /// `pi-rpc` 需要 cwd，chat adapter 需要 env，两者必然要同时出现。
    ///
    /// 变异验证：`spawn` 里删掉 `.with_env(spec.env)` 或
    /// `.with_current_dir_if(spec.cwd)` → 本用例红。
    #[tokio::test]
    async fn spawn_spec_combines_cwd_and_env() {
        let dir = tempfile::tempdir().expect("create temp dir");
        let dir_name = dir
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let child = spawn(
            &ExecTarget::Local,
            "sh",
            &["-c", "pwd; [ \"$NEEKO_SPEC_ENV\" = \"42\" ] && echo ENV_OK"],
            SpawnSpec::new()
                .with_cwd(Some(dir.path().to_str().unwrap()))
                .with_env(&[("NEEKO_SPEC_ENV", "42")])
                .kill_tree(),
        )
        .await
        .expect("spawn");
        let output = collect_child_output(child).await.expect("collect");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("ENV_OK"), "env not applied: {stdout}");
        assert!(stdout.contains(&dir_name), "cwd not applied: {stdout}");
    }

    /// `kill_tree` 默认 `false` —— 不传就不改进程组语义。
    #[test]
    fn spawn_spec_defaults_leave_kill_tree_off() {
        let spec = SpawnSpec::new();
        assert!(!spec.kill_tree);
        assert!(spec.cwd.is_none());
        assert!(spec.env.is_empty());

        assert!(SpawnSpec::new().kill_tree().kill_tree);
        assert_eq!(SpawnSpec::new().with_cwd(Some("/tmp")).cwd, Some("/tmp"));
        assert_eq!(SpawnSpec::new().with_env(&[("A", "1")]).env.len(), 1);
    }

    /// 典型同步调用点：无 Tokio 上下文的线程（普通 `#[test]` 线程即满足）。
    #[test]
    fn collect_blocking_captures_stdout_and_zero_exit() {
        let output = collect_blocking(&ExecTarget::Local, "sh", &["-c", "printf hello"]).unwrap();
        assert_eq!(output.exit_code, 0);
        assert_eq!(String::from_utf8_lossy(&output.stdout), "hello");
        assert!(output.stderr.is_empty());
    }

    #[test]
    fn collect_blocking_preserves_nonzero_exit_and_stderr() {
        let output =
            collect_blocking(&ExecTarget::Local, "sh", &["-c", "echo boom >&2; exit 3"]).unwrap();
        assert_eq!(output.exit_code, 3);
        assert!(String::from_utf8_lossy(&output.stderr).contains("boom"));
    }

    #[test]
    fn collect_blocking_with_sets_current_dir_and_env() {
        // Windows 上 Git Bash 的 pwd 输出 MSYS 路径(/c/Users/...),与 Windows
        // 路径(C:\Users\...)格式不同,不能直接 contains 全路径;改用唯一目录名
        // 验证 current_dir 已生效。
        let dir = tempfile::tempdir().expect("create temp dir");
        let dir_name = dir.path().file_name().unwrap().to_string_lossy();
        let output = collect_blocking_with(
            &ExecTarget::Local,
            SpawnOptions::new("sh", &["-c", "pwd; [ \"$NEEKO_TEST_ENV\" = \"42\" ]"])
                .with_current_dir(dir.path().to_str().unwrap())
                .with_env(&[("NEEKO_TEST_ENV", "42")]),
        )
        .unwrap();
        assert_eq!(output.exit_code, 0);
        assert!(
            String::from_utf8_lossy(&output.stdout).contains(dir_name.as_ref()),
            "stdout should mention the working dir: {}",
            String::from_utf8_lossy(&output.stdout)
        );
    }

    /// async 变体必须在 Tokio 运行时内正常完成（与同步桥相反，后者禁止在
    /// driver 线程调用）。
    #[tokio::test]
    async fn collect_runs_inside_tokio_runtime() {
        let output = collect(&ExecTarget::Local, "sh", &["-c", "printf runtime-ok"], None)
            .await
            .unwrap();

        assert_eq!(output.stdout, b"runtime-ok");
        assert_eq!(output.exit_code, 0);
    }

    /// `collect` 是**短命令**入口，不得把子进程挪进新进程组
    /// （`process_group(0)` 只在 `kill_tree` 长驻受管进程路径成立）。
    ///
    /// 回归守卫：`collect_in_dir` 曾经误走 `spawn_with`（强制 `kill_tree`），
    /// 使 git 等短命令脱离终端进程组、收不到终端信号。
    #[cfg(unix)]
    #[tokio::test]
    async fn collect_keeps_child_in_parent_process_group() {
        let output = collect(&ExecTarget::Local, "sh", &["-c", "ps -o pgid= -p $$"], None)
            .await
            .unwrap();

        let child_pgid: i32 = String::from_utf8_lossy(&output.stdout)
            .trim()
            .parse()
            .expect("ps should print the pgid");
        // SAFETY: getpgrp 无参数、无副作用，恒返回调用进程的进程组 id。
        let parent_pgid = unsafe { libc::getpgrp() };
        assert_eq!(
            child_pgid, parent_pgid,
            "collect 不得改变子进程组（收到 {child_pgid}，期望 {parent_pgid}）"
        );
    }

    /// stdin 必须立刻关闭：等待 EOF 的命令（`cat`）不得让采集永远挂起。
    #[tokio::test]
    async fn collect_closes_stdin_for_eof_waiting_command() {
        // @wall-clock-ok 挂死保护：stdin EOF 后 collect 必须有界
        let output = tokio::time::timeout(
            Duration::from_secs(3),
            collect(
                &ExecTarget::Local,
                "sh",
                &["-c", "cat >/dev/null; printf eof"],
                None,
            ),
        )
        .await
        .expect("collection should not wait indefinitely for stdin EOF")
        .unwrap();

        assert_eq!(output.stdout, b"eof");
    }

    /// 大量 stdout/stderr 必须并发抽干，否则管道缓冲写满即死锁。
    #[tokio::test]
    async fn collect_drains_large_stdout_and_stderr_concurrently() {
        // @wall-clock-ok 挂死保护：大输出抽干必须有界
        let output = tokio::time::timeout(
            Duration::from_secs(5),
            collect(
                &ExecTarget::Local,
                "sh",
                &[
                    "-c",
                    "yes o | head -c 1048576 & yes e | head -c 1048576 >&2 & wait",
                ],
                None,
            ),
        )
        .await
        .expect("collection should not deadlock on full stdio pipes")
        .unwrap();

        assert_eq!(output.stdout.len(), 1_048_576);
        assert_eq!(output.stderr.len(), 1_048_576);
    }

    /// `run` 非零退出必须返回结构化 `CommandFailed`（保留原始字节），
    /// 且 Display 走 UTF-8 stderr 文本而非字节数组。
    #[tokio::test]
    async fn run_returns_structured_command_failure() {
        let error = run(
            &ExecTarget::Local,
            "sh",
            &["-c", "printf out; printf err >&2; exit 9"],
        )
        .await
        .unwrap_err();

        match &error {
            ExecError::CommandFailed {
                code,
                stdout,
                stderr,
            } => {
                assert_eq!(*code, 9);
                assert_eq!(stdout, b"out");
                assert_eq!(stderr, b"err");
            }
            other => panic!("expected CommandFailed, got {other:?}"),
        }
        let display = error.to_string();
        assert!(
            display.contains("Command failed with code 9: err"),
            "display should use UTF-8 stderr text, got: {display}"
        );
        assert!(
            !display.contains("stderr=["),
            "display must not dump raw byte arrays, got: {display}"
        );
    }

    #[test]
    fn spawn_detached_launches_local_process_without_error() {
        // 成功启动：fire-and-forget，立即返回 Ok。
        spawn_detached(&ExecTarget::Local, "sh", &["-c", "true"]).expect("spawn sh");
    }

    #[test]
    fn spawn_detached_reports_spawn_failure() {
        // 不存在的命令：应返回 Io 错误而非 panic。
        let err = spawn_detached(
            &ExecTarget::Local,
            "definitely-not-a-real-command-987654",
            &[],
        )
        .unwrap_err();
        assert!(matches!(err, ExecError::Io(_)));
    }

    #[test]
    fn command_exists_blocking_local() {
        assert!(command_exists_blocking(&ExecTarget::Local, "sh"));
        assert!(!command_exists_blocking(
            &ExecTarget::Local,
            "definitely-not-a-real-command-987654"
        ));
    }

    #[test]
    fn command_exists_hermetic_via_explicit_path() {
        use crate::common::testing::make_executable;
        use crate::common::utils::command::local::command_exists_on_path;
        let dir = tempfile::tempdir().expect("tempdir");
        let bin_name = if cfg!(target_os = "windows") {
            "hermetic_exec_bin.exe"
        } else {
            "hermetic_exec_bin"
        };
        let bin_path = dir.path().join(bin_name);
        std::fs::write(&bin_path, b"#!/bin/sh\necho hi").expect("write");
        make_executable(&bin_path);
        let path = dir.path().to_string_lossy().to_string();
        // 显式 PATH 隔离：与全局 PATH / 是否装 sh/opencode 无关
        assert!(command_exists_on_path(bin_name, &path));
        assert!(!command_exists_on_path(bin_name, ""));
        assert!(!command_exists_on_path(
            "definitely-not-a-real-command-987654",
            &path
        ));
    }

    // ── 同步桥（永不 panic）───────────────────────────────────────────────

    /// 无 runtime 上下文（普通测试线程）→ 临时 runtime，正常工作。
    #[test]
    fn block_on_sync_works_on_plain_os_thread() {
        assert_eq!(block_on_sync("test_plain", async { 7 }).expect("ok"), 7);
    }

    /// `spawn_blocking` 是同步桥的**合法**调用点 → 必须正常工作。
    #[test]
    fn block_on_sync_works_in_spawn_blocking_context() {
        let join = crate::common::runtime::AppRuntime::from_tauri()
            .spawn_blocking(|| block_on_sync("test_blocking", async { 11 }));
        let value = tauri::async_runtime::block_on(join).expect("join");
        assert_eq!(value.expect("ok"), 11);
    }

    /// **核心保证**：多线程 runtime 的 async 任务体内调用 —— 不再 panic，
    /// 自动改到独立线程执行并返回原值。
    #[test]
    fn block_on_sync_does_not_panic_inside_async_task() {
        let join = crate::common::runtime::AppRuntime::from_tauri()
            .spawn(async { block_on_sync("test_in_async", async { 13 }).expect("must not panic") });
        let value = tauri::async_runtime::block_on(join).expect("join");
        assert_eq!(value, 13);
    }

    /// **核心保证**：current_thread runtime（`#[tokio::test]` 默认）内同样不 panic。
    #[tokio::test]
    async fn block_on_sync_works_inside_current_thread_runtime() {
        assert_eq!(
            block_on_sync("test_current_thread", async { 17 }).unwrap(),
            17
        );
    }

    /// 端到端：真实同步桥在 async 任务体内也能跑通
    /// （不再因 tokio 拒绝阻塞当前线程而 panic）。
    #[test]
    fn collect_blocking_does_not_panic_inside_async_task() {
        let join = crate::common::runtime::AppRuntime::from_tauri().spawn(async {
            let out = collect_blocking(&ExecTarget::Local, "sh", &["-c", "printf bridged"])
                .expect("must not panic");
            String::from_utf8_lossy(&out.stdout).into_owned()
        });
        let value = tauri::async_runtime::block_on(join).expect("join");
        assert_eq!(value, "bridged");
    }

    // ── script 形态（`collect_script` / `run_script`）───────────────────
    //
    // Local 分支的 shell 选择由 `LocalExecutor::spawn_script`（`platform::shell_launch::shell_argv`）
    // 决定（Windows `cmd /C`、Unix `sh -c`），平台断言在该模块的单测里；此处覆盖脚本语义。
    // WSL / SSH 分支不可在开发机直跑（需真实 distro / 主机），其登录脚本前缀由
    // `common::executor::login_script` 的纯函数单测与 CI 矩阵兜底。

    /// 跨平台：`echo <token>` 在 `sh` 与 `cmd` 下语义一致。
    #[tokio::test]
    async fn collect_script_local_echoes_stdout() {
        let output = collect_script(&ExecTarget::Local, "echo neeko-script-ok", None, &[])
            .await
            .unwrap();
        assert_eq!(output.exit_code, 0);
        assert!(
            String::from_utf8_lossy(&output.stdout).contains("neeko-script-ok"),
            "stdout: {:?}",
            String::from_utf8_lossy(&output.stdout)
        );
    }

    /// 非零退出并写 stderr 的脚本（`sh -c` / `cmd /c` 两套语法各一条真实腿）。
    #[cfg(unix)]
    const BOOM_SCRIPT: &str = "echo boom >&2; exit 3";
    #[cfg(windows)]
    const BOOM_SCRIPT: &str = "echo boom 1>&2 & exit /b 3";

    /// 非零退出码与 stderr 必须原样保留（`collect_script` 不把非零当错误）。
    #[tokio::test]
    async fn collect_script_local_propagates_nonzero_exit_and_stderr() {
        let output = collect_script(&ExecTarget::Local, BOOM_SCRIPT, None, &[])
            .await
            .unwrap();
        assert_eq!(output.exit_code, 3);
        assert!(
            String::from_utf8_lossy(&output.stderr).contains("boom"),
            "stderr: {:?}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    /// 打印 cwd 与测试环境变量的脚本（`pwd` / `cd` 两套语法各一条真实腿）。
    #[cfg(unix)]
    const CWD_ENV_SCRIPT: &str = "pwd; echo \"$NEEKO_TEST_ENV\"";
    #[cfg(windows)]
    const CWD_ENV_SCRIPT: &str = "cd & echo %NEEKO_TEST_ENV%";

    /// `current_dir` 与 `env` 必须经 `SpawnOptions` 送达脚本进程（不拼 `cd` / env 前缀）。
    #[tokio::test]
    async fn collect_script_local_applies_current_dir_and_env() {
        let dir = tempfile::tempdir().expect("create temp dir");
        let dir_name = dir
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();

        let output = collect_script(
            &ExecTarget::Local,
            CWD_ENV_SCRIPT,
            Some(dir.path().to_str().unwrap()),
            &[("NEEKO_TEST_ENV", "42")],
        )
        .await
        .unwrap();

        let stdout = String::from_utf8_lossy(&output.stdout);
        assert_eq!(output.exit_code, 0, "stdout: {stdout}");
        assert!(
            stdout.contains(&dir_name),
            "stdout should mention cwd: {stdout}"
        );
        assert!(stdout.contains("42"), "stdout should mention env: {stdout}");
    }

    /// `collect_with` 是 `collect` 的完整形态：`cwd` 与 `env` 必须送达子进程。
    ///
    /// 用 git 自己的 `GIT_CONFIG_COUNT` 机制读环境变量（跨平台，且不依赖 shell 语法），
    /// 再用 `rev-parse --show-toplevel` 证明 `current_dir` 生效。
    /// 变异验证：`collect_with` 丢掉 `opts`（退回 `SpawnOptions::new(cmd, args)`）→ 本用例红。
    #[tokio::test]
    async fn collect_with_applies_current_dir_and_env() {
        let dir = tempfile::tempdir().expect("create temp dir");

        let init = collect_with(
            &ExecTarget::Local,
            SpawnOptions::new("git", &["init", "-q", "-b", "main"])
                .with_current_dir(dir.path().to_str().unwrap()),
        )
        .await
        .expect("collect_with: git init");
        assert_eq!(init.exit_code, 0);

        let output = collect_with(
            &ExecTarget::Local,
            SpawnOptions::new("git", &["rev-parse", "--show-toplevel"])
                .with_current_dir(dir.path().to_str().unwrap())
                .with_env(&[
                    ("GIT_CONFIG_COUNT", "1"),
                    ("GIT_CONFIG_KEY_0", "neeko.test.probe"),
                    ("GIT_CONFIG_VALUE_0", "from-env"),
                ]),
        )
        .await
        .expect("collect_with");
        assert_eq!(output.exit_code, 0);
        let toplevel = String::from_utf8_lossy(&output.stdout).into_owned();
        let dir_name = dir
            .path()
            .file_name()
            .expect("tempdir has a name")
            .to_string_lossy()
            .into_owned();
        assert!(
            toplevel.contains(&dir_name),
            "current_dir 必须生效（期望含 `{dir_name}`）：{toplevel}"
        );

        let probe = collect_with(
            &ExecTarget::Local,
            SpawnOptions::new("git", &["config", "--get", "neeko.test.probe"])
                .with_current_dir(dir.path().to_str().unwrap())
                .with_env(&[
                    ("GIT_CONFIG_COUNT", "1"),
                    ("GIT_CONFIG_KEY_0", "neeko.test.probe"),
                    ("GIT_CONFIG_VALUE_0", "from-env"),
                ]),
        )
        .await
        .expect("collect_with: env probe");
        assert_eq!(probe.exit_code, 0);
        assert_eq!(
            String::from_utf8_lossy(&probe.stdout).trim(),
            "from-env",
            "env 必须送达子进程"
        );
    }

    /// `run_script` 成功路径：返回 trim 后的 stdout（`echo` 的换行被去掉）。
    #[tokio::test]
    async fn run_script_returns_trimmed_stdout() {
        let out = run_script(&ExecTarget::Local, "echo neeko-run")
            .await
            .unwrap();
        assert_eq!(out, "neeko-run");
    }

    /// 立即以退出码 3 结束的脚本（两套语法各一条真实腿）。
    #[cfg(unix)]
    const EXIT3_SCRIPT: &str = "exit 3";
    #[cfg(windows)]
    const EXIT3_SCRIPT: &str = "exit /b 3";

    /// `run_script` 失败路径：非零退出收敛为结构化 `CommandFailed`。
    #[tokio::test]
    async fn run_script_returns_command_failed_on_nonzero_exit() {
        let err = run_script(&ExecTarget::Local, EXIT3_SCRIPT)
            .await
            .unwrap_err();
        match err {
            ExecError::CommandFailed { code, .. } => assert_eq!(code, 3),
            other => panic!("expected CommandFailed, got {other:?}"),
        }
    }
    /// 同步桥（`status_worker` / `collapsed_probe` 走这条路径）同样必须只读：
    /// 「`git status` 不得刷新 `.git/index`」。依据见 `common::executor::env_defaults`。
    #[test]
    fn collect_blocking_git_status_does_not_refresh_index() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let repo = git2::Repository::init(&root).unwrap();
        let sig = git2::Signature::now("Test", "test@test.com").unwrap();
        std::fs::write(root.join("README.md"), "# Test\n").unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(std::path::Path::new("README.md")).unwrap();
            index.write().unwrap();
            let tree_id = index.write_tree().unwrap();
            let tree = repo.find_tree(tree_id).unwrap();
            repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
                .unwrap();
        }
        std::fs::write(root.join("untracked.txt"), "x\n").unwrap();

        let index_path = root.join(".git/index");
        let before = std::fs::metadata(&index_path).unwrap().modified().unwrap();
        let work_dir = root.to_string_lossy().to_string();
        let output = collect_blocking(
            &ExecTarget::Local,
            "git",
            &["-C", &work_dir, "status", "--porcelain"],
        )
        .unwrap();
        assert_eq!(output.exit_code, 0, "git status 应成功");
        let after = std::fs::metadata(&index_path).unwrap().modified().unwrap();

        assert_eq!(
            before, after,
            "facade 默认注入只读 env（见 common/executor/env_defaults.rs）：git status 不得刷新 index"
        );
    }
}
