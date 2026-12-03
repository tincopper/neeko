//! Unix 实现：`tcgetpgrp` 直接问终端驱动「前台进程组是谁」。

use std::os::fd::RawFd;

/// 前台探测的**目标**：一次 tick 需要的全部输入（PTY master 的 fd + shell 自己的 pid）。
///
/// # 为什么这个类型必须存在（红线 10）
///
/// fd 是 Unix 才有的概念，而消费它的 `terminal/services.rs` 是**平台无关**的管道代码：
/// 一旦它的签名里出现 `std::os::fd::RawFd`，Windows 就编译不过（该模块路径在 `os` 下被
/// `cfg(unix)` 门控）。2026-12 的真实故障正是这一条 —— 当时的修法想用
/// `#[cfg_attr(not(unix), allow(unused_variables))]` 让类型「在 Windows 也解析一下」，
/// 但那只是把平台差异写进了通用文件，编译错误照样在。
///
/// 正确形状：平台层把「探测需要什么」收成一个**不透明值**，通用层只表达
/// 「有没有目标」（`Option<ProbeTarget>`），构造与解释都留在本模块 —— 非目标平台给出
/// 同签名的空类型（`default.rs`），因此调用点**零 `#[cfg]`**。
#[derive(Clone, Copy)]
pub struct ProbeTarget {
    master_fd: RawFd,
    shell_pid: u32,
}

impl ProbeTarget {
    /// 从 portable-pty 的 master 与子进程 pid 构造；拿不到 fd 或 pid ⇒ `None`（退回静默窗口）。
    #[must_use]
    pub fn new(master: &dyn portable_pty::MasterPty, shell_pid: Option<u32>) -> Option<Self> {
        Some(Self {
            master_fd: master.as_raw_fd()?,
            shell_pid: shell_pid?,
        })
    }

    /// 前台进程组是否为这条会话的 shell（语义与自由函数 [`shell_is_in_foreground`] 同一份）。
    #[must_use]
    pub fn shell_is_in_foreground(&self) -> Option<bool> {
        shell_is_in_foreground(self.master_fd, self.shell_pid)
    }

    /// shell 自己的 pid —— 日志用：探测失败时也要能说清"问的是谁"。
    #[must_use]
    pub const fn shell_pid(&self) -> u32 {
        self.shell_pid
    }
}

/// 前台进程组是否为 `shell_pid`。
///
/// - `Some(true)` —— 前台是 shell 自己（prompt 在等输入，没有命令在跑）；
/// - `Some(false)` —— 前台是别的进程组（有命令在跑）；
/// - `None` —— 问不到（fd 无效 / 会话已退出 / `tcgetpgrp` 报错）。
///
/// 不阻塞：`tcgetpgrp` 是一次系统调用（读终端结构体里的一个字段），
/// 可以放进 100ms 的 watcher tick。
#[must_use]
pub fn shell_is_in_foreground(master_fd: RawFd, shell_pid: u32) -> Option<bool> {
    // SAFETY: `master_fd` 由调用方保证在调用期间有效（PTY handle 仍持有 master）。
    // `tcgetpgrp` 只是读终端的前台进程组字段，不改变任何状态；失败返回 -1。
    let foreground = unsafe { libc::tcgetpgrp(master_fd) };
    if foreground <= 0 {
        // -1 = 出错；0 = 没有前台进程组（会话已终止）。两者都是"问不到"。
        return None;
    }
    // `foreground` 是 pid_t（i32）；`shell_pid` 是 u32（portable-pty 给的类型）。
    // 截断到 i32 只在超过 2^31 的 pid 上出问题，而 Linux 的 pid_max 上限是 2^22。
    i32::try_from(shell_pid).ok().map(|pid| foreground == pid)
}

#[cfg(test)]
mod tests {
    //! 夹具用**真实 fork** 一个 PTY 会话首领（`setsid` + `TIOCSCTTY`），
    //! 与 `terminal::process_reaper::tests` 同一范式：`tcsetpgrp` 要求调用方拥有该终端的
    //! 会话，在测试进程里直接调会被 EPERM 拒绝（那样只会测出 `None`，测不到语义）。

    use super::*;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

    /// 打开一个 PTY master/slave 对。
    fn open_pty_pair() -> Option<(OwnedFd, OwnedFd)> {
        // SAFETY: POSIX 终端分配调用的标准用法；任何失败都返回 None（跳过用例）。
        unsafe {
            let master = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
            if master < 0 {
                return None;
            }
            let master = OwnedFd::from_raw_fd(master);
            if libc::grantpt(master.as_raw_fd()) != 0 || libc::unlockpt(master.as_raw_fd()) != 0 {
                return None;
            }
            let name = libc::ptsname(master.as_raw_fd());
            if name.is_null() {
                return None;
            }
            let slave = libc::open(name, libc::O_RDWR | libc::O_NOCTTY);
            if slave < 0 {
                return None;
            }
            Some((master, OwnedFd::from_raw_fd(slave)))
        }
    }

    /// fork 一个子进程：`setsid` + 把 slave 设为控制终端，然后成为前台进程组。
    ///
    /// `foreign` 为真时，子进程再 fork 一个孙进程放进**新**进程组并把它设为前台，
    /// 于是"前台"不是 shell 自己 —— 模拟"有命令在跑"。
    ///
    /// 返回 `(master, shell_pid)`；子进程在后台 `pause` 直到测试结束（被 kill）。
    fn spawn_pty_session(foreign: bool) -> Option<(OwnedFd, u32)> {
        let (master, slave) = open_pty_pair()?;
        // SAFETY: fork 后子进程只做 async-signal-safe 的 libc 调用并进入 pause 循环；
        // 父进程立即返回，不共享任何 Rust 运行时状态（不分配、不加锁）。
        let pid = unsafe { libc::fork() };
        if pid < 0 {
            return None;
        }
        if pid == 0 {
            // ── 子进程 ────────────────────────────────────────────────
            unsafe {
                libc::setsid();
                // `ioctl` 的 request 形参恒为 `c_ulong`，而 `TIOCSCTTY` 的整数宽度**随平台不同**：
                // macOS 是 `c_uint`、Linux 是 `c_ulong`、Solaris / Cygwin 是 `c_int`。这次加宽
                // 因此在多数 unix 上是必需的，只在 Linux 上看起来是恒等转换 ——
                // `clippy::useless_conversion` 按**当前 target** 判定，只会在 Linux 上报
                // （CI 的 `-D warnings` 会把它变成硬错）。允许范围收到这一条 `let` 上，
                // 不要挪到函数 / 模块级：那会让真正无用的转换也逃过检查。
                #[allow(clippy::useless_conversion)]
                let request: libc::c_ulong = libc::TIOCSCTTY.into();
                libc::ioctl(slave.as_raw_fd(), request, 0);
                if foreign {
                    // 孙进程进入独立进程组，并被设为前台 ⇒ 前台不是 shell。
                    let grandchild = libc::fork();
                    if grandchild == 0 {
                        libc::setpgid(0, 0);
                        libc::tcsetpgrp(slave.as_raw_fd(), libc::getpid());
                        loop {
                            libc::pause();
                        }
                    }
                    if grandchild > 0 {
                        libc::setpgid(grandchild, grandchild);
                        libc::tcsetpgrp(slave.as_raw_fd(), grandchild);
                    }
                } else {
                    libc::setpgid(0, 0);
                    libc::tcsetpgrp(slave.as_raw_fd(), libc::getpid());
                }
                loop {
                    libc::pause();
                }
            }
        }
        // ── 父进程 ────────────────────────────────────────────────────
        drop(slave);
        // 给子进程一点时间完成 setsid / tcsetpgrp（无同步原语：轮询到"能答"为止）。
        u32::try_from(pid).ok().map(|pid| (master, pid))
    }

    /// 轮询直到探测给出结果（子进程可能还没就绪），最多等 `timeout_ms`。
    fn probe_until_answer(
        master_fd: std::os::fd::RawFd,
        shell_pid: u32,
        want: bool,
    ) -> Option<bool> {
        for _ in 0..200 {
            let answer = shell_is_in_foreground(master_fd, shell_pid);
            if answer == Some(want) {
                return answer;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        shell_is_in_foreground(master_fd, shell_pid)
    }

    /// 前台就是 shell 自己 ⇒ `Some(true)`（prompt 在等输入）。
    #[test]
    fn shell_in_foreground_reads_as_idle() {
        let Some((master, shell_pid)) = spawn_pty_session(false) else {
            return; // 平台/沙箱不支持，跳过（不伪装成通过）
        };
        let answer = probe_until_answer(master.as_raw_fd(), shell_pid, true);
        // SAFETY: 清理夹具进程（它只在 pause 循环里）。
        unsafe { libc::kill(shell_pid.cast_signed(), libc::SIGKILL) };
        assert_eq!(answer, Some(true), "前台就是 shell 自己");
    }

    /// 前台是别的进程组 ⇒ `Some(false)`（有命令在跑）。
    #[test]
    fn a_foreign_foreground_group_reads_as_running() {
        let Some((master, shell_pid)) = spawn_pty_session(true) else {
            return;
        };
        let answer = probe_until_answer(master.as_raw_fd(), shell_pid, false);
        // SAFETY: 同上，先杀孙进程组再杀 shell。
        unsafe {
            libc::kill(-shell_pid.cast_signed(), libc::SIGKILL);
            libc::kill(shell_pid.cast_signed(), libc::SIGKILL);
        }
        assert_eq!(answer, Some(false), "前台是别的进程组 ⇒ 有命令在跑");
    }

    /// 无效 fd ⇒ `None`（问不到），**不是** `Some(false)`。
    ///
    /// 这条承重：把"问不到"折叠成"在跑"会让每个坏会话永久显示运行中 ——
    /// 正是 `11-30-session-state-evidence` 要消灭的那类谎。
    #[test]
    fn an_invalid_fd_reads_as_unknown() {
        let closed = {
            let Some((master, _slave)) = open_pty_pair() else {
                return;
            };
            master.as_raw_fd()
            // master 在此 drop ⇒ fd 关闭
        };
        assert_eq!(
            shell_is_in_foreground(closed, std::process::id()),
            None,
            "fd 已关闭 ⇒ 问不到"
        );
    }
}
