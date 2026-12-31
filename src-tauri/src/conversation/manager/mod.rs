//! `ConversationManager` 的模块拆分。
//!
//! 状态与标题通知管线在 [`core`]，扫描编排在 [`scan`]，glob 匹配在 [`glob`]，
//! 列表 / 搜索在 [`listing`]，正文分页在 [`transcript`]，恢复与导出在 [`resume`]，
//! 删除在 [`delete`]。本文件只做 `mod` 声明与 re-export（红线 9）。

mod core;
mod delete;
mod glob;
mod listing;
mod resume;
mod scan;
mod transcript;

#[cfg(test)]
mod tests;

pub use core::{ConversationManager, ConversationTitleObserver, ListScope, ScanProgressEvent};

#[cfg(test)]
pub(crate) use core::resolve_title;
