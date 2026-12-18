//! 下发给子进程的**会话身份**（唯一一行字面量 + 判定它为什么这样注入）。
//!
//! 与 `events.rs`（事件名常量）并列：跨栈 / 跨进程的字符串契约集中在本域的同级文件里，
//! `mod.rs` 保持纯声明（红线 9）。
//!
//! 键名本体已收敛到 [`crate::common::identity_env`]（执行层默认清洗 / 终端 / chat / 模板
//! 共用的唯一键表）；这里保留 `SESSION_ID_ENV` 这个既有导出路径。

pub use crate::common::identity_env::NEEKO_SESSION_ID as SESSION_ID_ENV;
