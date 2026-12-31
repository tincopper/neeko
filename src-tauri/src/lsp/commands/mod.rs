//! LSP 命令层：按「谁拥有这份数据」拆分的 `#[tauri::command]` 集合。
//!
//! 按命令族拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 会话生命周期与核心请求在 [`session`]，外部根 / 归档在 [`external`]，
//! 扩展表与设置在 [`settings`]，JSON-RPC 传输代理在 [`transport`]，
//! 跳转与工作区符号在 [`navigation`]，预授权文件读取在 [`preauthorized`]，
//! java-debug bundle 下载在 [`java_debug`]。
//!
//! `pub use *` 把子模块命令（含宏生成的 `__cmd__*`）拍平到本模块，路径
//! `crate::lsp::commands::<name>` 因此仍解析到同一份实现。

mod external;
mod java_debug;
mod navigation;
mod preauthorized;
mod session;
mod settings;
mod transport;

#[cfg(test)]
mod tests;

pub use external::*;
pub use java_debug::*;
pub use navigation::*;
pub use preauthorized::*;
pub use session::*;
pub use settings::*;
pub use transport::*;
