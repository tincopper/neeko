//! Reasonix 会话文件路径推导与主会话判定（纯函数，无 IO）。

use std::path::{Path, PathBuf};

/// Whether this path is a main session transcript under a project sessions dir.
pub(crate) fn is_main_reasonix_session(file_path: &Path) -> bool {
    let name = match file_path.file_name().and_then(|s| s.to_str()) {
        Some(n) => n,
        None => return false,
    };
    if !name.ends_with(".jsonl") {
        return false;
    }
    // Exclude noise suffixes / keywords
    if name.contains("recovery")
        || name.ends_with(".events.jsonl")
        || name.ends_with(".conflicts.jsonl")
        || name.ends_with(".event-index.json")
    {
        return false;
    }
    // Must live under .../sessions/ and not under .../sessions/subagents/
    let comps: Vec<&str> = file_path
        .components()
        .filter_map(|c| c.as_os_str().to_str())
        .collect();
    if comps
        .windows(2)
        .any(|w| w[0] == "sessions" && w[1] == "subagents")
    {
        return false;
    }
    comps.contains(&"sessions")
}

pub(super) fn project_path_from_file(file_path: &Path) -> Option<String> {
    // .../projects/<sanitized>/sessions/<file>
    let mut comps: Vec<&std::ffi::OsStr> = file_path.iter().collect();
    while let Some(last) = comps.last() {
        if *last == "sessions" {
            comps.pop();
            break;
        }
        comps.pop();
    }
    let sanitized = comps.last()?.to_str()?;
    if sanitized.is_empty() {
        return None;
    }
    // 编码规则与 claude / qoder / codebuddy 同一条：实现只有一份（`shared`）。
    Some(crate::conversation::adapters::unsanitize_project_dir(
        sanitized,
    ))
}

pub(super) fn meta_path_for(jsonl: &Path) -> PathBuf {
    let mut p = jsonl.as_os_str().to_os_string();
    p.push(".meta");
    PathBuf::from(p)
}

/// Sibling event log: `foo.jsonl` → `foo.events.jsonl` (not `foo.jsonl.events`).
pub(super) fn events_path_for(jsonl: &Path) -> PathBuf {
    let stem = jsonl
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("session");
    jsonl
        .parent()
        .map(|p| p.join(format!("{stem}.events.jsonl")))
        .unwrap_or_else(|| PathBuf::from(format!("{stem}.events.jsonl")))
}
