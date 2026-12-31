//! macOS FSEvents 后端：递归订阅 + `FSEventStreamSetExclusionPaths` 物理排除 ignored 子树。
//!
//! **来源与许可**：本文件是 `notify 6.1.1`（CC0-1.0 公共领域奉献）`src/fsevent.rs` 的移植，保留其
//! flags → `notify::Event` 的翻译语义，只在 `run()` 中 `FSEventStreamStart` **之前**
//! 插入 `FSEventStreamSetExclusionPaths`（notify 未调用该 API）。移植而非重写是为了
//! 消除**事件语义漂移**风险：下游 `classify.rs` 依赖 `EventKind` 分类。
//!
//! 为什么需要自写后端：notify 6.1.1 把底层 `FSEventStreamRef` 私有化，且 `watch()` 每次都
//! stop + 重建流，无法注入 exclusion 集合。所需 FFI 绑定（`fsevent-sys 4.1.0`）已全部具备，
//! 不新增任何 FFI crate。
//!
//! **正确性不依赖本后端**：ignored 子树内部的事件即使被送达，W1 的结构事件收敛仍会丢弃；
//! 本后端只是让内核不再向本进程投递，省掉 OS 侧回调成本。
//!
//! **上游同步策略**：本文件与 `notify` 的版本绑定（`Cargo.toml` 中 `notify` 的版本）。
//! 升级 notify 时必须重新 diff 其 `src/fsevent.rs`，把 flags→`EventKind` 映射的变更
//! 合并进来（下游 `classify.rs` 依赖该映射）；`watch()` 的 stop/rebuild 语义与本次新增的
//! `update_exclusions()` 也应一并核对。若未来 notify 自行暴露 exclusion 配置项，
//! 优先回退到上游实现（减少 fork 面）。
//!
//! 模块布局（红线 9：本文件只做 `mod` 声明与 `pub use`）：类型在 [`core`]，flags → Event
//! 翻译在 [`flags`]，路径过滤在 [`filter`]，排除集合在 [`exclusions`]，流生命周期在
//! [`lifecycle`]，FFI 回调在 [`callback`]。

mod callback;
mod core;
mod exclusions;
mod filter;
mod flags;
mod lifecycle;

#[cfg(test)]
mod tests;

pub use core::MacFseventWatcher;
#[cfg(test)]
pub(super) use exclusions::MAX_FSEVENT_EXCLUSIONS;
