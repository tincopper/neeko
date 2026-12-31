//! 路径过滤：该路径是否落在本流的订阅范围内（纯函数，不碰 FFI）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// 该路径是否落在本流的订阅范围内（**纯函数**，不碰 FFI）。
///
/// 规则（与 notify/上游一致）：
/// - 递归订阅的根 → 任意后代都算；
/// - 非递归订阅的根 → 仅根自身或其直接子项算（子项因为 notify 的语义需要上报，
///   由下游 `classify` 决定去留）。
///
/// **为什么抽出来**：这段判定原先内联在 `callback_impl` 的 FFI 回调里，验证它必须
/// 建真实 FSEvents 流（debug 构建下实测把 fseventsd 打到 78% CPU）。抽出后可直接
/// 喂 `(path, recursive_info)` 断言，零流零 IO。
pub(super) fn should_handle_event(path: &Path, recursive_info: &HashMap<PathBuf, bool>) -> bool {
    for (watched, recursive) in recursive_info {
        if path.starts_with(watched) {
            if *recursive || path == watched {
                return true;
            }
            if path.parent() == Some(watched.as_path()) {
                return true;
            }
        }
    }
    false
}
