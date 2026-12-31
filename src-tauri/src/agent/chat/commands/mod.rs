//! Agent Chat 命令层：按「谁拥有这份数据」拆分的 `#[tauri::command]` 集合。
//!
//! 命令层保持极薄（AGENTS.md 红线 6）：反序列化 + 校验 → 调度到 bridge / 会话注册表。
//! 全部活跃逻辑在 bridge / adapter 矩阵里。
//!
//! 按职责拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! IPC 载荷与执行地址在 [`request`]，agent / 项目 / 执行地址的解析在 [`context`]，
//! 会话启动三入口在 [`stream`]，启动尾段（登记 live 会话 + 桥接泵）在 [`pipeline`]，
//! 会话控制命令在 [`control`]。
//!
//! `pub use *` 把子模块命令（含宏生成的 `__cmd__*`）拍平到本模块，路径
//! `crate::agent::chat::commands::<name>` 因此仍解析到同一份实现。

mod context;
mod control;
mod pipeline;
mod request;
mod stream;

#[cfg(test)]
mod tests;

pub(crate) use context::*;
pub use control::*;
pub(crate) use pipeline::*;
pub use request::*;
pub use stream::*;
