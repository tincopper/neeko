//! Neeko 会话身份环境变量的**唯一键表**（跨 Rust 进程边界 ↔ hook 模板的契约）。
//!
//! # 为什么单独一层
//!
//! 身份键名同时被四处消费：PTY 注入、chat agent spawn、执行层默认清洗、hook 模板
//! （经 `agent/hooks/templates/` 与 `EnvHints`）。任一处手写字面量都会在改名时静默
//! 漂移；本模块放在 `common` 最低层，`common::executor` / `terminal` / `agent` 都能
//! 依赖它而不形成环。
//!
//! # 默认清洗（第一性原理的不变量）
//!
//! 环境变量沿进程树无条件继承，不表达作用域。Neeko 应用本身是多会话宿主，它进程里
//! 继承来的 `NEEKO_SESSION_ID` 描述的是「启动它的那个终端」，不是它创建的任何会话。
//! 因此**任何子进程的基线环境都不带这些键**：每个 spawn 出口在应用显式 env 之前先用
//! [`AMBIENT_KEYS`] 剥除；只有专属某一会话的进程子树根（PTY 会话、每会话独占的 chat
//! agent 进程）才在边界处显式写入 [`NEEKO_SESSION_ID`]。
//!
//! 禁止在本进程调用 `std::env::set_var` / `remove_var` 解决此问题：那是全局进程状态
//! 且与多线程不同步（同 `common/executor/env_defaults.rs` 的否决）。

/// 会话 id 的**环境变量名**（跨栈契约，改这里必须同步 `agent/hooks/templates/`）。
///
/// 注入点是 PTY 子进程的 env（本地 `CommandBuilder::env`）/ 同一条 shell 前缀里的
/// `export`（WSL / SSH）以及每会话独占的 chat agent 进程；进程树内的后代
/// （agent CLI → hook shim）继承它，于是 hook 上报能精确归因到「哪个会话」。
///
/// 读取侧不在这里：模板正文由 `agent/hooks/templates/` 内嵌，二者的一致性由
/// `agent/hooks/templates/tests.rs::embedded_templates_read_the_session_id_env_key` 钉住。
pub const NEEKO_SESSION_ID: &str = "NEEKO_SESSION_ID";

/// 项目 id 的辅助提示键（模板会回传，通知归因使用）。
///
/// 当前没有注入点（见任务 `12-18-neeko-session-id-env-leak` 的范围决策）；仍纳入
/// [`AMBIENT_KEYS`]，防止未来被内嵌 shell 从启动终端继承。
pub const NEEKO_PROJECT_ID: &str = "NEEKO_PROJECT_ID";

/// 团队 id（成员 PTY 注入，见 `agent::team::identity`）。
pub const NEEKO_TEAM_ID: &str = "NEEKO_TEAM_ID";

/// 团队成员 id（`{name}@{team}`，见 `TeamMember.id`）。
pub const NEEKO_TEAM_MEMBER_ID: &str = "NEEKO_TEAM_MEMBER_ID";

/// 团队**共享区** env：长内容交接的落点目录（`paths::team_share_dir` 的装配结果）。
///
/// 成员把大文件写进这里，工具只传路径 —— 正文不再挤进 4 KiB 的 summary / PTY 字节流。
/// 它是**身份/事实** env，不是凭证（无害于 `/proc/<pid>/environ` 与子进程继承），
/// 所以走 `member_env`，不走 `NEEKO_TEAM_TOKEN` 那条 `credentials_env` 通道。
pub const NEEKO_TEAM_SHARE_DIR: &str = "NEEKO_TEAM_SHARE_DIR";

/// 团队成员**凭证** env：那一族的 CLI（`bearer_token_env_var`）从环境变量读 token。
///
/// 同一个名字在三处重合：启动参数模板里的 `{{token_env}}`、子进程 env 的 key
/// （`SpawnPlan::credentials_env`）、端点读的 header 值 —— 任一处手写字面量出错，
/// 表现都是「成员起来了但 401」。
pub const NEEKO_TEAM_TOKEN: &str = "NEEKO_TEAM_TOKEN";

/// Headless 翻译静音键：值为 `"1"` 时自家 hook 模板在 HTTP 出口立即返回（不满处上报）。
///
/// 默认子进程先按 [`AMBIENT_KEYS`] 剥掉，只有显式 `env` 才生效 —— 因此普通会话不会
/// 被静音，而翻译 headless 进程显式写入它且不携带 `NEEKO_SESSION_ID`。
pub const NEEKO_HOOK_SILENT: &str = "NEEKO_HOOK_SILENT";

/// 所有 spawn 出口都必须先从继承环境里剥掉的本应用身份键。
///
/// 这是「默认无菌」的唯一清单：执行层 / PTY 创建点循环它做 `env_remove`，随后才应用
/// 各自显式的 env（包括会话边界写入的 [`NEEKO_SESSION_ID`] 与团队成员 env）。
pub const AMBIENT_KEYS: &[&str] = &[
    NEEKO_SESSION_ID,
    NEEKO_PROJECT_ID,
    NEEKO_TEAM_ID,
    NEEKO_TEAM_MEMBER_ID,
    NEEKO_TEAM_SHARE_DIR,
    NEEKO_TEAM_TOKEN,
    NEEKO_HOOK_SILENT,
];

#[cfg(test)]
mod tests {
    use super::*;

    /// 键表必须覆盖全部身份键；漏一个就会在对应 spawn 出口残留可继承的旧身份。
    #[test]
    fn ambient_keys_cover_every_identity_key() {
        for key in [
            NEEKO_SESSION_ID,
            NEEKO_PROJECT_ID,
            NEEKO_TEAM_ID,
            NEEKO_TEAM_MEMBER_ID,
            NEEKO_TEAM_SHARE_DIR,
            NEEKO_TEAM_TOKEN,
            NEEKO_HOOK_SILENT,
        ] {
            assert!(
                AMBIENT_KEYS.contains(&key),
                "{key} 必须在 AMBIENT_KEYS 中（默认清洗的唯一清单）"
            );
        }
        assert_eq!(AMBIENT_KEYS.len(), 7, "清单只应包含这 7 个身份键");
    }

    /// 公开常量在既有归属模块里必须与这里逐字同源（re-export，不是第二份字面量）。
    #[test]
    fn reexported_constants_point_at_the_same_keys() {
        assert_eq!(crate::live_sessions::SESSION_ID_ENV, NEEKO_SESSION_ID);
        use crate::agent::team::identity::env as team;
        assert_eq!(team::TEAM_ID_ENV, NEEKO_TEAM_ID);
        assert_eq!(team::TEAM_MEMBER_ID_ENV, NEEKO_TEAM_MEMBER_ID);
        assert_eq!(team::TEAM_SHARE_DIR_ENV, NEEKO_TEAM_SHARE_DIR);
        assert_eq!(team::TEAM_TOKEN_ENV, NEEKO_TEAM_TOKEN);
    }
}
