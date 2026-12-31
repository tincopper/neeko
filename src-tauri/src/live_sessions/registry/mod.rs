//! Live session 注册表：**内存唯一事实** + 写穿持久化。
//!
//! 本文件只做 `mod` 声明与 re-export（红线 9）。不变量的完整陈述在 [`core`]（`Registry`
//! 与它的锁形状），各文件按**拥有的数据**分工：
//!
//! | 文件 | 拥有的东西 |
//! | --- | --- |
//! | [`core`] | 类型、字段、锁 / 版本号 / 落盘闸门等基础设施 |
//! | [`identity`] | `agent_id` 的一次性升级、`native_session_id` 的记录 / 改绑 |
//! | [`lifecycle`] | 条目的创建 / 摘除 / 恢复 / 搬迁 |
//! | [`queries`] | 只读投影 |
//! | [`signals`] | 信号驱动的状态转移入口 |
//! | [`transition`] | 状态转移的纯规则核心 |
//! | [`report`] | 标题 / 可见性 / 用户提交的上报合并写 |
//! | [`tabs`] / [`tab_state`] | 多 tab 模式的加锁外壳 / 纯变换 |

mod core;
mod identity;
mod lifecycle;
mod queries;
mod report;
mod signals;
mod tab_state;
mod tabs;
mod transition;

#[cfg(test)]
mod tests;

pub use core::Registry;
pub use identity::{NativeIdOutcome, ReportAuthority};
pub use tabs::TabEventKind;
