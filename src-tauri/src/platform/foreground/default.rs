//! 非 Unix 实现：没有等价概念，**构造即 `None`、查询恒 `None`**（= 问不到）。
//!
//! Windows 的 ConPTY 不暴露"前台进程组"：控制台宿主只给出输入/输出流，
//! 进程树关系需要 Job Object 或 WMI 查询，且"谁在前台"与"谁还活着"不是同一个问题。
//!
//! 按 PRD R3，问不到就**不发信号**、退回静默窗口 —— 不做部分支持。
//! 硬凑一个 `bool` 会给出比"未知"更坏的断言。
//!
//! # 为什么这里也有 `ProbeTarget`（红线 10）
//!
//! 消费方 `terminal/services.rs` 是平台无关的管道代码：它只表达「有没有探测目标」。
//! 非目标平台给出的空类型让那个调用点**零 `#[cfg]`** —— 平台差异在编译期被替换成
//! 「永远是空」，而不是让通用层在运行期判断平台、也不是让它在签名里写 Unix 的类型
//! （`std::os::fd` 在 Windows 上根本不存在，那会直接把 Windows 编译打断）。

/// 本平台没有前台进程组概念 ⇒ 不存在可探测的目标。
#[derive(Clone, Copy)]
pub struct ProbeTarget(());

impl ProbeTarget {
    /// 恒 `None`：本平台构造不出探测目标（与 Unix 版同签名）。
    #[must_use]
    pub const fn new(
        _master: &dyn portable_pty::MasterPty,
        _shell_pid: Option<u32>,
    ) -> Option<Self> {
        None
    }

    /// 恒 `None`：问不到（本方法只可能被 `Some(target)` 调用，而本平台构造不出）。
    #[must_use]
    pub const fn shell_is_in_foreground(&self) -> Option<bool> {
        None
    }

    /// 恒 `0`：本平台没有 shell pid 可言（只为与 Unix 版同签名）。
    #[must_use]
    pub const fn shell_pid(&self) -> u32 {
        0
    }
}
