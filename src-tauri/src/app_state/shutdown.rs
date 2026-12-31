//! 关闭协议与「正在重启」标志。
//!
//! 组合根只声明要清理哪些域（两阶段任务表）；两阶段清理的机制在
//! [`crate::common::shutdown::run_cleanup_and_exit`] / `run_cleanup_phases`。

use std::sync::atomic::Ordering;
use std::sync::Arc;

use super::core::AppStateWrapper;

impl AppStateWrapper {
    /// 关闭全部后台服务并退出进程。
    ///
    /// 组合根只声明"要清理哪些域"（两阶段任务表）；两阶段清理的**机制**在
    /// [`crate::common::shutdown::run_cleanup_and_exit`]。
    ///
    /// 阶段划分（顺序不可交换）：
    /// - `tasks`：各域**自己**收尾（terminal / watcher / lsp / http）。LSP 需要秒级
    ///   宽限跑完 `shutdown` → `exit` → 等进程退出；
    /// - `finalizers`：对所有域生效的**收割器**，只在全部 task 结束后才跑。
    ///   `kill_all_live` 是整树 SIGKILL（毫秒级），与优雅域并行就会截断在途写入。
    pub fn shutdown_background_and_exit(&self) {
        self.live_sessions.begin_shutdown();
        let (tasks, finalizers) = self.cleanup_tasks();
        crate::common::shutdown::run_cleanup_and_exit(tasks, finalizers);
    }

    /// 只关闭后台服务、**不退出进程**（应用内升级安装前使用）。
    ///
    /// 与 [`Self::shutdown_background_and_exit`] 共用同一份任务表；`begin_shutdown`
    /// 是幂等的原子置位，清理任务本身也按「取走句柄」或「关闭已空集合」设计，
    /// 因此重复调用安全（`app.restart()` 触发的 `Destroyed` 会再进一次退出路径）。
    pub fn shutdown_background(&self) {
        self.live_sessions.begin_shutdown();
        let (tasks, finalizers) = self.cleanup_tasks();
        crate::common::shutdown::run_cleanup_phases(tasks, finalizers);
    }

    /// 标记「正在重启」：关闭协议据此跳过 `shutdown_background_and_exit`。
    pub fn mark_restarting(&self) {
        self.restarting.store(true, Ordering::SeqCst);
    }

    /// 是否已进入应用内升级后的重启流程。
    #[must_use]
    pub fn is_restarting(&self) -> bool {
        self.restarting.load(Ordering::SeqCst)
    }

    /// 构造两阶段清理任务表（各域收尾 → 收割器）。
    fn cleanup_tasks(
        &self,
    ) -> (
        Vec<crate::common::shutdown::CleanupTask>,
        Vec<crate::common::shutdown::CleanupTask>,
    ) {
        let terminal_manager = self.terminal_router.local().clone();
        let remote_terminal_manager = self.terminal_router.remote().clone();
        let watcher_manager = self.watcher_manager.clone();
        let lsp_manager = self.lsp_manager.clone();
        // HTTP 句柄用 Arc 克隆取走：清理闭包是 FnOnce + Send，不能借用 &self。
        let http_server = Arc::clone(&self.http_server);
        let team_server = Arc::clone(&self.team_server);
        let team_reaper = Arc::clone(&self.team_reaper);

        let tasks: Vec<crate::common::shutdown::CleanupTask> = vec![
            (
                "terminal",
                Box::new(move || terminal_manager.close_all_sessions()),
            ),
            (
                "remote",
                Box::new(move || remote_terminal_manager.close_all_sessions()),
            ),
            ("watcher", Box::new(move || watcher_manager.stop_all())),
            ("lsp", Box::new(move || lsp_manager.close_all_sessions())),
            // HTTP 引擎：发 graceful shutdown 并等待在途请求收敛（有界 ≤200ms）。
            // 运行在独立的 `shutdown-http` OS 线程 → `block_on_shutdown` 契约成立。
            (
                "http",
                Box::new(move || {
                    let handle = http_server
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .take();
                    if let Some(mut handle) = handle {
                        handle.stop();
                    }
                }),
            ),
            // 租约回收器：只 abort 一个循环（见 `reaper` 模块文档）。
            (
                "team-reaper",
                Box::new(move || {
                    let reaper = team_reaper
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .take();
                    if let Some(reaper) = reaper {
                        reaper.stop();
                    }
                }),
            ),
            // 团队端点：独立 listener，同样要 graceful shutdown —— 否则关闭时在途的
            // `team_wait` 会把进程退出拖到超时。`TeamServer::stop` 消费自身，取出来再停。
            (
                "team-http",
                Box::new(move || {
                    let server = team_server
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .take();
                    if let Some(server) = server {
                        server.stop();
                    }
                }),
            ),
        ];

        // 收割阶段：git 长操作子进程树（git → hook → pnpm → vitest/cargo）没有自己的
        // 生命周期守卫，退出前按登记表逐个驱动终止策略（宿主本地树杀 / SSH 远端 kill）。
        // 必须**最后**跑：LSP 的 checkpoint 窗口是秒级，整树 SIGKILL 是毫秒级，并行
        // 等于每次退出都截断在途写入（审计 lifecycle #1）。
        let finalizers: Vec<crate::common::shutdown::CleanupTask> = vec![(
            "git-children",
            Box::new(crate::common::executor::kill_all_live),
        )];

        (tasks, finalizers)
    }
}
