use crate::core::project::ProjectEnvironment;
use crate::terminal::launch::TerminalLaunch;
use crate::AppError;

/// 域边界的启动参数校验：**拒绝而不是降级**。
///
/// 三条判据（都是「静默降级会让调用方拿到一个看起来正常、实际不可用的会话」）：
///
/// 1. `command`（shell 一行）与 `argv`（精确 argv）**互斥** —— 同时给意味着调用方不知道
///    自己要哪一种，而任何一种解释都会丢掉另一半意图；
/// 2. `argv` 必须至少含程序名 —— 空列表退化成交互 shell，成员「起来了但没连上」；
/// 3. `extra_env` 只能注入 **Local** 路径 —— WSL 走 `wsl.exe -- bash -c`、SSH 走远端 shell，
///    变量进不去内层进程，静默丢弃会让成员的上报**没有身份**（团队上下文里等于拒绝归属，
///    表现为「成员永远不产出」，离家太远）。
pub(super) fn ensure_launch_valid(
    env: &ProjectEnvironment,
    launch: &TerminalLaunch,
) -> Result<(), AppError> {
    if launch.command.is_some() && launch.argv.is_some() {
        return Err(AppError::InvalidInput(
            "`command` (one shell line) and `argv` (exact argv) are mutually exclusive".to_string(),
        ));
    }
    if let Some(argv) = &launch.argv {
        if argv.is_empty() {
            return Err(AppError::InvalidInput(
                "an argv launch needs a program as its first element; an empty argv would silently \
                 fall back to an interactive shell"
                    .to_string(),
            ));
        }
    }
    if !launch.extra_env.is_empty() && !matches!(env, ProjectEnvironment::Local) {
        return Err(AppError::Unsupported(
            "identity env can only be injected into a local PTY session; the WSL and SSH paths \
             run the process in a different shell, so the variables would be dropped and the \
             session would report without an identity"
                .to_string(),
        ));
    }
    Ok(())
}
