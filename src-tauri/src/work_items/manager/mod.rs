//! 工作项域业务规则 —— 阶段流转合法性、时间戳推进、执行记录。
//!
//! # 同步 API（不是疏漏）
//!
//! 本地工作项落 SQLite，每个操作都是「一行读 / 一行写」的短事务。做成 `async` 只会把
//! 一次微秒级的同步调用塞进异步状态机，再逼调用方决定要不要 `spawn_blocking`（红线 3 的
//! 无意义形态）。真正需要阻塞池的是**长 I/O**（git、PTY、ssh），不是本地库。
//!
//! # 时间戳由「注入」而非「现取」
//!
//! 每条写路径都有一个私有 `*_at` 变体：公开方法用 [`crate::common::utils::time::now_millis`]，测试传自己的时钟。
//! 这让「`update` 必须推进 `updated_at`」这条断言不需要 `sleep`（sleep 会让这类测试
//! 在 CI 上又慢又偶发红）。
//!
//! # 错误口径
//!
//! 返回 [`crate::common::error::AppError`]（同 `agent/team/manager/`）：业务拒绝是 `InvalidInput` / `NotFound`，
//! 库错误经 `From<anyhow::Error>` 落成 `Unknown`。**不要**在这一层 `unwrap` 任何东西 ——
//! 本域没有必需的不变量（`Now` 取不到时间也只会退化成 0）。

mod core;
mod support;

#[cfg(test)]
mod tests;

pub use core::{StageEvent, WorkItemManager};
