//! OpenCode 主题支持：主题 JSON 结构与配色表。
//!
//! 按职责拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 主题 JSON 结构体与序列化在 [`schema`]，5 套配色表在 [`themes`]。

mod schema;
mod themes;

pub(crate) use themes::theme_files;
