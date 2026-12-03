//! 更新安装形态探测（Platform Adapter）。
//!
//! 平台差异：Linux 只有 AppImage 能自替换，`.deb` 由包管理器托管；macOS `.app` 与
//! Windows NSIS 均可原地升级。业务代码只调用 [`install_mode`]，本文件保持纯声明
//! （红线 9 / 10）。

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::install_mode;

#[cfg(not(target_os = "linux"))]
mod native;
#[cfg(not(target_os = "linux"))]
pub use native::install_mode;
