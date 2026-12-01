//! 非 Unix 实现：没有等价概念，恒 `None`（= 问不到）。
//!
//! Windows 的 ConPTY 不暴露"前台进程组"：控制台宿主只给出输入/输出流，
//! 进程树关系需要 Job Object 或 WMI 查询，且"谁在前台"与"谁还活着"不是同一个问题。
//!
//! 按 PRD R3，问不到就**不发信号**、退回静默窗口 —— 不做部分支持。
//! 硬凑一个 `bool` 会给出比"未知"更坏的断言。

use std::os::fd::RawFd;

/// 恒 `None`：本平台没有前台进程组概念。
#[must_use]
pub fn shell_is_in_foreground(_master_fd: RawFd, _shell_pid: u32) -> Option<bool> {
    None
}
