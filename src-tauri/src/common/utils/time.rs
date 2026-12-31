//! 时钟原语：全仓唯一的 epoch 毫秒实现。

/// 当前 epoch 毫秒。
///
/// 审计行 / 事件的时间戳都由它生成 —— 多一套时钟会让两条相邻事件可能倒序，
/// 且测试无法同时钉住。
#[must_use]
pub fn now_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}
