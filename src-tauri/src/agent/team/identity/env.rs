//! 注入给成员 PTY 的身份 env。
//!
//! # 单一源
//!
//! env 名的常量**只在** [`crate::common::identity_env`] 定义（本模块仅 re-export
//! 保持既有路径）；注入侧（`team_spawn`）必须调 [`member_env`]，上报侧的字段名由
//! `hooks::ingest::attribution::EnvHints` 承载 —— 两侧因此不可能漂移。
//!
//! # 为什么返回 `Vec` 而不是 `HashMap`
//!
//! 调用方（`create_session` 的 env 列表）需要**稳定顺序**，且同名重复项要能被发现，
//! 而不是被静默覆盖。

pub use crate::common::identity_env::{
    NEEKO_TEAM_ID as TEAM_ID_ENV, NEEKO_TEAM_MEMBER_ID as TEAM_MEMBER_ID_ENV,
    NEEKO_TEAM_SHARE_DIR as TEAM_SHARE_DIR_ENV, NEEKO_TEAM_TOKEN as TEAM_TOKEN_ENV,
};

/// 注入到成员 PTY 的 env（与既有 `NEEKO_SESSION_ID` / `NEEKO_PROJECT_ID` 并列）。
///
/// `share_dir` 由调用方从**执行层的同一个 state_root** 派生
/// （`paths::team_share_dir_under`）—— 管理器的路径校验与成员实际拿到的 env 必须是
/// 同一个字符串，否则成员写在共享区的文件会被校验判成越界。
///
/// 返回 `Vec<(String, String)>` 而不是 `HashMap`：调用方（`create_session` 的 env 列表）
/// 需要**稳定顺序**，且同名重复项要能被发现，而不是被静默覆盖。
#[must_use]
pub fn member_env(
    team_id: &str,
    member_id: &str,
    share_dir: &std::path::Path,
) -> Vec<(String, String)> {
    vec![
        (TEAM_ID_ENV.to_owned(), team_id.to_owned()),
        (TEAM_MEMBER_ID_ENV.to_owned(), member_id.to_owned()),
        (
            TEAM_SHARE_DIR_ENV.to_owned(),
            share_dir.to_string_lossy().to_string(),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::testing::abs_fixture;

    /// env 名与常量同源（注入侧与断言侧不可能漂移）。
    #[test]
    fn member_env_keys_come_from_the_constants() {
        let (_tmp, share) = abs_fixture("share");
        let env = member_env("tm_1", "w1@tm_1", &share);
        assert_eq!(env.len(), 3);
        assert_eq!(env[0].0, TEAM_ID_ENV);
        assert_eq!(env[0].1, "tm_1");
        assert_eq!(env[1].0, TEAM_MEMBER_ID_ENV);
        assert_eq!(env[1].1, "w1@tm_1");
        assert_eq!(env[2].0, TEAM_SHARE_DIR_ENV);
        assert_eq!(env[2].1, share.to_string_lossy());
        // 断言常量字面量本身（改名即改协议 —— preamble、错误文案与注入是同一契约）。
        assert_eq!(TEAM_ID_ENV, "NEEKO_TEAM_ID");
        assert_eq!(TEAM_MEMBER_ID_ENV, "NEEKO_TEAM_MEMBER_ID");
        assert_eq!(TEAM_SHARE_DIR_ENV, "NEEKO_TEAM_SHARE_DIR");
    }

    /// 凭证 env 的名字是**协议**：渲染进 `--bearer-token-*` 的那个名字、子进程 env 的 key、
    /// 端点读到的 header 值三者同源。改名要同时改三处，所以在这里钉住字面量。
    #[test]
    fn the_token_env_name_is_pinned_and_distinct_from_the_identity_env() {
        assert_eq!(TEAM_TOKEN_ENV, "NEEKO_TEAM_TOKEN");
        assert_ne!(TEAM_TOKEN_ENV, TEAM_ID_ENV);
        assert_ne!(TEAM_TOKEN_ENV, TEAM_MEMBER_ID_ENV);
        // 身份 env **不含**凭证（`member_env` 的三个键里不许出现它）。
        let env = member_env("tm_1", "w1@tm_1", &abs_fixture("share").1);
        assert!(
            env.iter().all(|(key, _)| key != TEAM_TOKEN_ENV),
            "凭证必须走 `credentials_env`，不能混进身份 env：{env:?}"
        );
    }

    /// 顺序稳定：调用方按列表注入 env，覆盖顺序会让同名项被静默吞掉。
    #[test]
    fn member_env_order_is_stable() {
        let share = abs_fixture("share").1;
        let a = member_env("t", "m", &share);
        let b = member_env("t", "m", &share);
        assert_eq!(a, b);
        assert_eq!(a[0].0, TEAM_ID_ENV, "team 在前，member 在后，share 最后");
    }
}
