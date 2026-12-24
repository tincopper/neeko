//! 有界静音集合与 hook 丢弃判据。
//!
//! 无会话翻译的 hook 静音是双保险：
//! 1. 源头：headless / 临时进程带 `NEEKO_HOOK_SILENT=1`，模板顶层直接返回；
//! 2. 服务端兜底：共享 `opencode serve` 插件与旧 shim 不知道静音键，靠 ingest 投递前
//!    按「`tr_` 会话 id」或「已登记静默的 native session id」丢弃。

use std::collections::{HashSet, VecDeque};
use std::sync::{LazyLock, Mutex};

use crate::agent::hooks::ingest::event::HookEvent;

use super::types::TR_SESSION_ID_PREFIX;

/// 静音集合容量上限（FIFO 淘汰，防常驻内存无界增长）。
pub(crate) const MAX_MUTED_NATIVE_SESSIONS: usize = 2048;

/// 有界 FIFO 静音集合（纯数据结构，可独立单测）。
#[derive(Debug)]
pub(crate) struct MuteRegistry {
    order: VecDeque<String>,
    set: HashSet<String>,
    capacity: usize,
}

impl MuteRegistry {
    pub(crate) fn new(capacity: usize) -> Self {
        Self {
            order: VecDeque::new(),
            set: HashSet::new(),
            capacity,
        }
    }

    pub(crate) fn mute(&mut self, id: &str) {
        let id = id.trim();
        if id.is_empty() || self.set.contains(id) || self.capacity == 0 {
            return;
        }
        while self.order.len() >= self.capacity {
            if let Some(oldest) = self.order.pop_front() {
                self.set.remove(&oldest);
            }
        }
        self.set.insert(id.to_string());
        self.order.push_back(id.to_string());
    }

    pub(crate) fn contains(&self, id: &str) -> bool {
        self.set.contains(id.trim())
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.set.len()
    }
}

static MUTE_REGISTRY: LazyLock<Mutex<MuteRegistry>> =
    LazyLock::new(|| Mutex::new(MuteRegistry::new(MAX_MUTED_NATIVE_SESSIONS)));

/// 把 OpenCode / 回退会话的原生 session id 登记进进程内静音集合。
pub(crate) fn mute_native_session(id: &str) {
    if let Ok(mut registry) = MUTE_REGISTRY.lock() {
        registry.mute(id);
    }
}

/// 该原生 session id 是否在静音集合中。
pub(crate) fn is_native_session_muted(id: &str) -> bool {
    MUTE_REGISTRY
        .lock()
        .map(|registry| registry.contains(id))
        .unwrap_or(false)
}

fn has_tr_neeko_session(event: &HookEvent) -> bool {
    event
        .hints
        .neeko_session_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|id| id.starts_with(TR_SESSION_ID_PREFIX))
}

/// 静音判据的唯一实现：`tr_` 前缀，或 native session id 已在静音集合中。
///
/// 集合查询注入（`muted`）：生产走进程内全局表，测试走独立 `MuteRegistry`。
fn is_suppressed_hook_by(event: &HookEvent, muted: impl FnOnce(&str) -> bool) -> bool {
    has_tr_neeko_session(event) || muted(&event.agent_session_id)
}

/// 生产入口：静音集合中的事件不进阻塞池投递（未更新的旧 shim / 共享 serve 插件同样生效）。
pub(crate) fn is_suppressed_hook(event: &HookEvent) -> bool {
    is_suppressed_hook_by(event, is_native_session_muted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::hooks::ingest::attribution::EnvHints;

    /// 判据的可注入版本：测试用独立 registry，不碰进程内全局表。
    fn is_suppressed_hook_with(event: &HookEvent, reg: &MuteRegistry) -> bool {
        is_suppressed_hook_by(event, |id| reg.contains(id))
    }

    fn event(agent_session_id: &str, neeko_session_id: Option<&str>) -> HookEvent {
        HookEvent {
            agent_session_id: agent_session_id.into(),
            event: "turn_completed".into(),
            cwd: None,
            detail: None,
            title: None,
            title_source: None,
            hints: EnvHints {
                neeko_session_id: neeko_session_id.map(str::to_string),
                ..Default::default()
            },
            seq: None,
        }
    }

    #[test]
    fn registry_is_dedup_and_fifo_bounded() {
        let mut reg = MuteRegistry::new(2);
        reg.mute("a");
        reg.mute("a");
        assert_eq!(reg.len(), 1);
        reg.mute("b");
        reg.mute("c");
        assert_eq!(reg.len(), 2);
        assert!(!reg.contains("a"), "oldest must be evicted");
        assert!(reg.contains("b"));
        assert!(reg.contains("c"));
        reg.mute("   ");
        assert_eq!(reg.len(), 2, "blank id ignored");
    }

    #[test]
    fn tr_prefix_hook_is_suppressed_only_at_prefix() {
        let reg = MuteRegistry::new(4);
        let tr = event("native-x", Some("tr_p1_abc"));
        assert!(is_suppressed_hook_with(&tr, &reg));
        // 中部出现 tr_ 不得误判
        let normal = event("native-x", Some("ac_tr_abc"));
        assert!(!is_suppressed_hook_with(&normal, &reg));
        let plain = event("native-x", None);
        assert!(!is_suppressed_hook_with(&plain, &reg));
    }

    #[test]
    fn production_gate_suppresses_tr_prefix_hooks() {
        assert!(is_suppressed_hook(&event("native-x", Some("tr_p_1"))));
        assert!(!is_suppressed_hook(&event("native-unmuted-y", None)));
    }

    #[test]
    fn muted_native_session_suppresses_even_tr_less_hook() {
        let mut reg = MuteRegistry::new(4);
        reg.mute("serve-sid-1");
        assert!(is_suppressed_hook_with(&event("serve-sid-1", None), &reg));
        assert!(!is_suppressed_hook_with(&event("serve-sid-2", None), &reg));
    }
}
