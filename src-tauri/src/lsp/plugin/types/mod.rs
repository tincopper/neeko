//! Core plugin types and user-facing settings (no language table).
//!
//! 按域分组（红线 15 的落点：语言差异是插件数据，不是通用模块的分支）：
//! [`install`] 安装配方与会话调优 · [`roots`] 会话根范围与外部根探针 ·
//! [`archive`] 归档成员落盘 · [`source`] 源码下载 ·
//! [`descriptor`] `LspPlugin` 描述符 · [`settings`] config.json 设置与前端 DTO。
//!
//! 本文件只做 `mod` 声明与 re-export（红线 9）。

mod archive;
mod descriptor;
mod install;
mod roots;
mod settings;
mod source;

#[cfg(test)]
mod tests;

pub use archive::*;
pub use descriptor::*;
pub use install::*;
pub use roots::*;
pub use settings::*;
pub use source::*;
