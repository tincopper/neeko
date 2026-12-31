//! GitHub PR provider（`gh` CLI 实现）的模块拆分。
//!
//! 按「谁拥有这份数据」拆分（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! - [`json`] —— `gh` JSON 响应 → 领域类型的映射（纯函数）
//! - [`provider`] —— [`GitHubPrProvider`] 类型、构造与 [`PrProvider`] 实现
//!

mod json;
mod provider;

pub use provider::GitHubPrProvider;
