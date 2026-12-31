//! Shell command / script resolution（本地 shell 解析与 SSH argv 脚本）。

use portable_pty::CommandBuilder;

use super::logging::log_info;

/// SSH 会话的 shell 前缀：注入会话身份、终端能力，并切到运行根。
///
/// 抽成纯函数（无 IO）以便直测；`cwd` / id 都经统一 POSIX 转义，
/// `cd` 失败立即退出，避免后续输入在错误目录执行。
///
/// **不带结尾换行**：它的消费方是 `exec "$SHELL" -l -c '<本函数>'`，脚本由 argv 送达，
/// 不需要（也不该）以「一行输入」的形态出现。
#[must_use]
pub(crate) fn remote_shell_prefix(cwd: &str, session_id: &str) -> String {
    use crate::common::utils::command::local::quote_shell_arg;
    format!(
        "export {}={}; export COLORTERM=truecolor; cd {} || exit 1",
        crate::live_sessions::SESSION_ID_ENV,
        quote_shell_arg(session_id),
        quote_shell_arg(cwd)
    )
}

/// SSH 会话要执行的**完整 argv 脚本**（`exec "$SHELL" -l -c <它>`）。
///
/// 三件事必须在这里一次做完，且**不经 tty 输入流**：
///
/// 1. `export NEEKO_SESSION_ID` / `COLORTERM` —— 远端拿不到宿主 env，只能走 shell；
/// 2. `cd <run root>` —— 会话的起点目录；
/// 3. `exec "$SHELL" -i` —— 交给**交互式**登录 shell 接管这条 channel。
///
/// `-i` 不可省：`-c` 默认执行完就退出，少了 `-i` 会得到一个立即结束的终端。
/// `exec` 不可省：留一层中间 shell 会吞掉 Ctrl-D / 作业控制 / 退出码。
///
/// 为什么整条走 argv 而不是「`request_shell()` 之后 `channel.data()`」：后者是往 tty
/// **输入流**写字节，交互式 shell 会把它当用户键入**原样回显**，并且与用户抢跑
/// （字符插进命令中间）。WSL 侧一直是 argv 形态（`bash -c`），SSH 侧此前不是。
#[must_use]
pub(crate) fn remote_shell_script(cwd: &str, session_id: &str) -> String {
    format!(
        "{}; exec \"${{SHELL:-bash}}\" -l -i",
        remote_shell_prefix(cwd, session_id)
    )
}

/// Build a local shell command, respecting user-configured shell override.
pub(crate) fn build_local_shell_cmd(shell_override: &Option<String>) -> CommandBuilder {
    if let Some(ref s) = shell_override {
        if !s.is_empty() {
            log_info(&format!("[PTY] Using configured shell: {}", s));
            return build_shell_cmd(s);
        }
    }
    default_shell_cmd()
}

fn build_shell_cmd(shell: &str) -> CommandBuilder {
    let name = std::path::Path::new(shell)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(shell)
        .to_lowercase();

    if name == "powershell.exe" || name == "powershell" || name == "pwsh.exe" || name == "pwsh" {
        let mut c = CommandBuilder::new(shell);
        c.arg("-ExecutionPolicy");
        c.arg("Bypass");
        c.arg("-NoLogo");
        c
    } else {
        CommandBuilder::new(shell)
    }
}

fn default_shell_cmd() -> CommandBuilder {
    if cfg!(target_os = "windows") {
        let mut c = CommandBuilder::new("powershell.exe");
        c.arg("-ExecutionPolicy");
        c.arg("Bypass");
        c.arg("-NoLogo");
        log_info("[PTY] Using default shell: powershell.exe");
        c
    } else {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| {
            if std::path::Path::new("/bin/bash").exists() {
                "/bin/bash".to_string()
            } else {
                "/bin/sh".to_string()
            }
        });
        log_info(&format!("[PTY] Using default shell: {}", shell));
        CommandBuilder::new(&shell)
    }
}
