//! 命令层共享的入参校验。
//!
//! 只此一条纯函数：空白 id 是「你传错了」（`InvalidInput`），不是「它不在了」（`NotFound`）。

use crate::common::error::AppError;

/// id 入参的**唯一**校验：不能为空。
///
/// 空白 id 给一句 `InvalidInput` 而不是让它落成 `NotFound`：两者对调用方含义完全不同
/// （「你传错了」vs「它不在了」），而 `team_id: ""` 几乎只能是面板的 bug。
pub(super) fn require_id(value: String, field: &str) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(format!("{field} must not be empty")));
    }
    Ok(trimmed.to_owned())
}
