//! 创建失败的负缓存（I4：同一 `(project, language)` 的创建失败在冷却窗口内不重复探测 / spawn）。
//!
//! 事故背景：`lua-language-server` 未安装时，`ensure_session_async` 在**每条**
//! `lsp_transport` / `lsp_request` 上调用 `get_or_create_session`，而后者对失败没有任何
//! 记忆 —— 一个文件的 didOpen + 若干次 hover 就是若干轮真实的「检查安装 → 探测 → spawn
//! → 失败」。一次「服务器没装」被放大成「每个文件一轮真实进程尝试」。
//!
//! 判据是**纯函数**：`now` 由调用方传入，测试不依赖真实时钟（R6）。
//!
//! # 写入/清除点（单一写点 ⇒ 不需要在快路径上防御）
//!
//! - **写**：只有 `manager::get_or_create_session` 的慢路径失败一处；
//! - **清**：慢路径成功、显式重试（`close_session_for_restart`）、Stop
//!   （`close_session_impl` / `stop_all_sessions_for_project`）、项目停用（`evict_project`）。
//!
//! 因此「有记录」蕴含「该键当前没有活会话」：成功创建必然已经把记录清掉。
//! 活会话的快路径**不**为此加锁（那是每条 didOpen/didChange/hover 都走的最高频路径）。
//!
//! # 为什么另存一份失败文案（而不是读 `AttemptDiagnostics`）
//!
//! 两者生命周期不同：证据要长存（View Logs 的数据源，重启也在），冷却只需 30s 内
//! 回同一句话。若让冷却去读证据的内部形状，就把「瞬态调度」耦合到「长期证据」上，
//! 证据格式一变冷却就跟着坏。文案是**返回给调用方的错误体**，属于本模块的产物。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 冷却窗口：要足够长以吞掉「一个文件打开 + 若干 hover/didOpen」的突发（毫秒级到秒级），
/// 又要足够短，让「用户刚装好服务器、直接再开文件」在可接受时间内自愈。
///
/// **它是常量，不是配置**（YAGNI）：真正的救援路径是显式重试（chip Retry 会立即清缓存），
/// 这个数字只兜「用户什么都没点」的情形。要调时改一处 + 本文件的用例。
pub(crate) const CREATION_FAILURE_COOLDOWN: Duration = Duration::from_secs(30);

/// 一条创建失败记录。
#[derive(Debug, Clone)]
struct CreationFailure {
    /// 失败文案：冷却命中时**原样**返回（与第一次尝试逐字相同，前端 chip 文案不漂移）。
    message: String,
    /// 记录时刻（判据只做 `now - at` 比较）。
    at: Instant,
    /// 所属项目路径：`evict_project` 按它**精确匹配**（不做键字符串前缀 —— 路径含 `:` 也不误伤）。
    project_path: String,
}

/// 创建失败的负缓存。语义上与 `session_store` 正交：它管「活着的进程」，本结构管
/// 「上次尝试失败过，别在冷却窗口内再来一次」。
#[derive(Default)]
pub(crate) struct CreationFailureCache {
    entries: Mutex<HashMap<String, CreationFailure>>,
}

impl CreationFailureCache {
    #[must_use]
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// 冷却窗口内的失败文案；过期条目**顺手摘除**（一次查找即一次清理，不需要后台定时器）。
    pub(crate) fn lookup(&self, key: &str, now: Instant) -> Option<String> {
        let mut entries = self.entries.lock().ok()?;
        let failure = entries.get(key)?;
        if now.saturating_duration_since(failure.at) >= CREATION_FAILURE_COOLDOWN {
            entries.remove(key);
            return None;
        }
        Some(failure.message.clone())
    }

    /// 记一次失败（同 key 覆盖：最新一次的原因才是用户该看到的那条）。
    pub(crate) fn record(&self, key: &str, project_path: &str, message: &str, now: Instant) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.insert(
                key.to_string(),
                CreationFailure {
                    message: message.to_string(),
                    at: now,
                    project_path: project_path.to_string(),
                },
            );
        }
    }

    /// 显式清除（成功创建 / 重启 / 停止 / 项目停用）。
    pub(crate) fn clear(&self, key: &str) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.remove(key);
        }
    }

    /// 确定性驱逐（项目移除 / 停用）：按条目自持的 `project_path` **精确相等**匹配。
    ///
    /// 与 `AttemptDiagnosticsStore::evict_project` 同一判据、同一调用点 —— 创建失败没有
    /// 会话对象，所以「逐 key `clear`」覆盖不到它（`close_sessions_for_project` 只遍历
    /// **活会话**的语言列表）。
    pub(crate) fn evict_project(&self, project_path: &str) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.retain(|_, failure| failure.project_path != project_path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "/tmp/proj:lua";
    const PROJECT: &str = "/tmp/proj";

    /// R6：判据是纯函数 —— 两侧边界都由调用方给的 `now` 决定，不睡时钟。
    #[test]
    fn cached_failure_expires_after_the_cooldown() {
        let cache = CreationFailureCache::new();
        let t0 = Instant::now();
        cache.record(KEY, PROJECT, "lua-language-server not found", t0);

        assert_eq!(
            cache.lookup(KEY, t0).as_deref(),
            Some("lua-language-server not found"),
            "记录当刻必须命中"
        );
        assert_eq!(
            cache.lookup(
                KEY,
                t0 + CREATION_FAILURE_COOLDOWN - Duration::from_millis(1)
            ),
            Some("lua-language-server not found".to_string()),
            "窗口内（边界内侧）仍命中"
        );
        assert_eq!(
            cache.lookup(KEY, t0 + CREATION_FAILURE_COOLDOWN),
            None,
            "到达冷却窗口边界即过期"
        );
        // 过期条目被顺手摘除：再次查询仍是 None（不是「过期后又活过来」）。
        assert_eq!(cache.lookup(KEY, t0 + CREATION_FAILURE_COOLDOWN), None);
    }

    #[test]
    fn record_overwrites_and_clear_removes() {
        let cache = CreationFailureCache::new();
        let t0 = Instant::now();

        cache.record(KEY, PROJECT, "first reason", t0);
        cache.record(KEY, PROJECT, "second reason", t0);
        assert_eq!(
            cache.lookup(KEY, t0).as_deref(),
            Some("second reason"),
            "同 key 覆盖：最新一次原因才是要展示的那条"
        );

        cache.clear(KEY);
        assert_eq!(cache.lookup(KEY, t0), None, "显式清除后不再命中");
    }

    /// 驱逐按项目身份精确匹配：`/tmp/proj` 不得误伤 `/tmp/proj-2`。
    #[test]
    fn evict_project_matches_project_identity_exactly() {
        let cache = CreationFailureCache::new();
        let t0 = Instant::now();
        cache.record("/tmp/proj:lua", "/tmp/proj", "boom", t0);
        cache.record("/tmp/proj-2:lua", "/tmp/proj-2", "boom", t0);

        cache.evict_project("/tmp/proj");

        assert_eq!(cache.lookup("/tmp/proj:lua", t0), None);
        assert_eq!(
            cache.lookup("/tmp/proj-2:lua", t0).as_deref(),
            Some("boom"),
            "前缀相同的另一个项目不得被驱逐"
        );
    }
}
