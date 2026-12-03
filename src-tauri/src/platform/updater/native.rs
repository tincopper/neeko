//! macOS / Windows 安装形态：`.app` 替换与 NSIS 安装器都支持原地升级。

use crate::updater::InstallMode;

/// macOS / Windows 恒可原地升级。
#[must_use]
pub const fn install_mode() -> InstallMode {
    InstallMode::InPlace
}
