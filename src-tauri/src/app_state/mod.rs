//! 组合根：集中组装所有 manager / store，并提供**只读访问器**。
//!
//! 职责边界（见 `.trellis/spec/backend/directory-structure.md`「app_state.rs 的职责」）：
//! **只组装字段 + 构造 + 共享状态的读取**。域内策略（会话分派、清理机制、路径匹配…）
//! 一律留在各自的领域模块 —— 组合根不得沉淀业务逻辑。
//!
//! 按职责拆分（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//!
//! | 文件 | 拥有的东西 |
//! | --- | --- |
//! | [`core`] | `AppStateWrapper` 字段声明与 [`ResolvedWorkspace`] |
//! | [`assembly`] | 构造与装配（`assemble` / 依赖注入 / `Default`） |
//! | [`accessors`] | 运行期句柄与凭据端口的读写访问器 |
//! | [`workspace`] | 项目 / Workspace 解析 |
//! | [`shutdown`] | 关闭协议与重启标志 |

mod accessors;
mod assembly;
mod core;
mod shutdown;
mod workspace;

#[cfg(test)]
mod tests;

pub use core::AppStateWrapper;
