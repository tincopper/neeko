//! SSH remote terminal session management.
//!
//! 按「谁拥有这份数据」拆成同级模块（红线 9：本文件只做
//! `mod` 声明与 `pub use`）：
//!
//! | 文件 | 拥有的东西 |
//! | --- | --- |
//! | [`manager`] | `RemoteTerminalManager` / `SSHHandle` 状态、resize / close / drain 查询、日志原语 |
//! | [`session`] | 会话创建：SSH 通道建立、PTY 请求、argv 启动与 IO 泵线程 |
//! | [`connection`] | 一次性连接探活与远端目录列举 |
//! | [`theme`] | 远程主题文件与项目 TUI 配置安装 |

mod connection;
mod manager;
mod session;
mod theme;

#[cfg(test)]
mod tests;

pub use manager::RemoteTerminalManager;
