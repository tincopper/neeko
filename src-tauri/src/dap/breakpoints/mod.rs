//! 断点领域：状态仓储（`store`）+ 有效断点过滤（`effective`）+ 改名后的路径迁移规则
//! （`migration`）+ 全链路编排（`service`）。

mod effective;
mod migration;
pub(crate) mod service;
mod store;

/// 对外只暴露过滤函数、路径迁移的**规则入口**与仓储类型：`service` 是编排层（由
/// `manager` / `launch` 调用），`rewrite_breakpoint_path` / `specs_for_file` 是仓储内部
/// 构造细节（它们只服务于自己的调用方，不因 `pub` 而存活）。
pub use effective::effective_breakpoints;
pub use migration::{breakpoint_key, BreakpointPathMigration};
pub use store::BreakpointStore;
