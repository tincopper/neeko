//! 懒命名标题：`{CODEX_HOME}/session_index.jsonl` 的 `id` → `thread_name` 查表。
//!
//! 索引缺失 / 不可读不是错误（返回 `None`）；读盘结果以 `(len, modified)` 签名做
//! 进程内缓存，签名变化才重读。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

pub(super) const CODEX_SESSION_INDEX_FILE: &str = "session_index.jsonl";

/// Signature-cached map of session id → thread_name from one `session_index.jsonl`.
pub(super) struct SessionIndexTitleCache {
    index_path: PathBuf,
    /// `(len, modified)` of the index file when titles were loaded.
    signature: (u64, SystemTime),
    titles: HashMap<String, String>,
}

pub(super) static SESSION_INDEX_TITLE_CACHE: Mutex<Option<SessionIndexTitleCache>> =
    Mutex::new(None);

/// Walk up from a rollout path to the parent of a `sessions` directory (= codex home).
fn codex_home_from_session_file(session_file: &Path) -> Option<PathBuf> {
    let mut current = session_file.parent()?;
    loop {
        if current
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n == "sessions")
        {
            return current.parent().map(|p| p.to_path_buf());
        }
        match current.parent() {
            Some(parent) if parent != current => current = parent,
            _ => return None,
        }
    }
}

/// Best-effort title from `{codex_home}/session_index.jsonl` (`id` → `thread_name`).
/// Missing / unreadable index is non-fatal (returns None).
pub(super) fn lookup_session_index_title(session_file: &Path, session_id: &str) -> Option<String> {
    if session_id.is_empty() {
        return None;
    }
    let codex_home = codex_home_from_session_file(session_file)?;
    let titles = read_session_index_titles(&codex_home);
    titles.get(session_id).cloned()
}

fn index_file_signature(path: &Path) -> Option<(u64, SystemTime)> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    Some((meta.len(), modified))
}

/// # Why `#[allow(clippy::expect_used)]` is safe
///
/// 锁只保护标题缓存且不会在持锁期间 panic，`expect` 的文案标明了不变量。
#[allow(clippy::expect_used)]
fn read_session_index_titles(codex_home: &Path) -> HashMap<String, String> {
    let index_path = codex_home.join(CODEX_SESSION_INDEX_FILE);
    let signature = match index_file_signature(&index_path) {
        Some(s) => s,
        None => return HashMap::new(),
    };

    {
        let cache = SESSION_INDEX_TITLE_CACHE
            .lock()
            .expect("infallible: session index title cache");
        if let Some(entry) = cache.as_ref() {
            if entry.index_path == index_path && entry.signature == signature {
                return entry.titles.clone();
            }
        }
    }

    let titles = read_session_index_titles_from_disk(&index_path);
    {
        let mut cache = SESSION_INDEX_TITLE_CACHE
            .lock()
            .expect("infallible: session index title cache");
        *cache = Some(SessionIndexTitleCache {
            index_path,
            signature,
            titles: titles.clone(),
        });
    }
    titles
}

fn read_session_index_titles_from_disk(index_path: &Path) -> HashMap<String, String> {
    let mut titles = HashMap::new();
    let content = match std::fs::read_to_string(index_path) {
        Ok(c) => c,
        Err(_) => return titles,
    };
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(record) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let Some(id) = record.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(name) = record
            .get("thread_name")
            .or_else(|| record.get("threadName"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        titles.insert(id.to_string(), name.to_string());
    }
    titles
}
