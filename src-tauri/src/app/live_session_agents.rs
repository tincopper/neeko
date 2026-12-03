//! 组合根适配：把 agent 注册表接到 live-sessions 的**端口**上。
//!
//! # 为什么这层必须在这里
//!
//! 会话域需要回答「用户提交的这行命令启动的是哪个 agent」，但它**不许**持有那张命令表
//! （红线 17：`AgentConfig.command` 的事实源是 agent 域）。它只声明一个端口：
//! [`crate::live_sessions::AgentCommandResolver`]。
//!
//! 谁来实现：
//!
//! - 让 `live_sessions` 直接读 `AgentManager` 会把两个域焊在一起（会话域认识 agent 的
//!   注册表内部结构）—— 不行；
//! - 让 `agent::manager`（域核心）实现会话域的 trait，会让核心模块承担**接线**职责 ——
//!   判据与接线是两件事，混在一处就再也说不清「这个类型为什么认识 live_sessions」；
//! - **组合根同时认识两边**，所以适配放这里（与 [`super::RegistryMemberSessions`] 同一条理由）。
//!
//! # 这里没有规则
//!
//! 判据是 [`AgentManager::resolve_command`]（纯函数，住在 agent 域）；裁决是
//! `live_sessions::Registry::promote_agent_identity`（住在会话域）。本类型只做一件事：
//! 取锁 → 转调 → 放锁。
//!
//! # 锁序契约
//!
//! `resolve` **绝不在持锁期间**回调注册表；调用方（`Registry::report_terminal_input`）
//! 也必须在取注册表锁**之前**调用它 —— 于是两把锁永不嵌套，嵌套顺序不由调用点决定
//! （`.trellis/spec/backend/concurrency-guidelines.md`）。

use std::sync::{Arc, Mutex};

use crate::agent::manager::AgentManager;
use crate::live_sessions::AgentCommandResolver;

/// [`AgentCommandResolver`] 的生产实现。
pub struct AgentManagerResolver {
    manager: Arc<Mutex<AgentManager>>,
}

impl AgentManagerResolver {
    /// 用组合根装配出来的 `agent_manager` 建一个端口实现。
    ///
    /// 只存 `Arc`：识别读的是同一份注册表（用户新增 / 覆盖的 agent 立即可识别）。
    #[must_use]
    pub const fn new(manager: Arc<Mutex<AgentManager>>) -> Self {
        Self { manager }
    }
}

impl AgentCommandResolver for AgentManagerResolver {
    fn resolve(&self, line: &str) -> Option<String> {
        // 锁中毒 ⇒ 记 warn 并返回 `None`：识别失败只是回到今天的行为（这一行仍是纯 shell），
        // 而 panic 会把「用户敲了一行命令」升级成整个 IPC 线程的致命错误。
        let Ok(manager) = self.manager.lock() else {
            log::warn!("agent manager lock poisoned: command detection disabled for this line");
            return None;
        };
        manager.resolve_command(line).map(str::to_string)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 端口的**生产实现**真的在说话（不是空壳）。
    ///
    /// 组合根的接线用例（`app_state::tests`）只能证「接上了」，证不了「接的是个会说话的
    /// 实现」—— 把 `resolve` 写成恒 `None` 时，所有端到端行为都退回到「不识别」而不报错。
    #[test]
    fn the_production_resolver_answers_from_the_agent_manager() {
        let manager = Arc::new(Mutex::new(AgentManager::new()));
        let resolver = AgentManagerResolver::new(Arc::clone(&manager));

        assert_eq!(resolver.resolve("claude"), Some("claude-code".to_string()));
        assert_eq!(resolver.resolve("ls"), None, "不是 agent 启动命令");
    }

    /// 锁中毒 ⇒ `None`（不 panic）：识别失败只是回到「这一行仍是纯 shell」。
    ///
    /// 中毒场景真实存在（另一个持锁线程 panic），而这条链路挂在用户每次提交输入上 ——
    /// 在那里 panic 会把一次敲键升级成 IPC 线程致命错误。
    #[test]
    fn a_poisoned_agent_manager_lock_disables_detection_without_panicking() {
        let manager = Arc::new(Mutex::new(AgentManager::new()));
        let resolver = AgentManagerResolver::new(Arc::clone(&manager));

        let poisoner = Arc::clone(&manager);
        let poisoned = std::thread::spawn(move || {
            let _guard = poisoner.lock().expect("first lock succeeds");
            panic!("poison the lock on purpose");
        })
        .join();
        assert!(poisoned.is_err(), "前置：锁真的中毒了");

        assert_eq!(
            resolver.resolve("claude"),
            None,
            "中毒 ⇒ 不识别（不是 panic，也不是猜一个 id）"
        );
    }
}
