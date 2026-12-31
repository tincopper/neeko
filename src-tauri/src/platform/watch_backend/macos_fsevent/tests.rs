//! `macos_fsevent` 单测。

use super::filter::should_handle_event;
use super::flags::{translate_flags, StreamFlags};
use super::{MacFseventWatcher, MAX_FSEVENT_EXCLUSIONS};
use notify::Event;
use std::path::{Path, PathBuf};
use std::sync::mpsc;

// ── 纯函数：路径过滤与 flags 翻译（零流、零 IO）────────────────────────
//
// 这三个 `*_on_real_fs` 用例原先各自建 1 条真实 FSEvents 流来验证
// 「事件是否到达」。但到达与否是 **内核行为**（Apple API），不是本仓代码；
// 本仓真正拥有的是下面两个纯判定。debug 构建下建流实测 78% CPU（release 0.7%），
// 而它们能覆盖的「我们的代码」仅此而已。

use std::collections::HashMap;

fn recursive_info(entries: &[(&str, bool)]) -> HashMap<PathBuf, bool> {
    entries
        .iter()
        .map(|(p, r)| (PathBuf::from(p), *r))
        .collect()
}

#[test]
fn should_handle_event_accepts_descendants_of_recursive_root() {
    let map = recursive_info(&[("/repo", true)]);
    assert!(should_handle_event(Path::new("/repo/a/b/c.txt"), &map));
    assert!(should_handle_event(Path::new("/repo"), &map));
    // 根之外
    assert!(!should_handle_event(Path::new("/other/x"), &map));
}

#[test]
fn should_handle_event_for_non_recursive_root_only_root_and_direct_children() {
    let map = recursive_info(&[("/repo/.git", false)]);
    assert!(should_handle_event(Path::new("/repo/.git"), &map), "根自身");
    assert!(
        should_handle_event(Path::new("/repo/.git/HEAD"), &map),
        "直接子项（由下游 classify 决定去留）"
    );
    assert!(
        !should_handle_event(Path::new("/repo/.git/refs/heads/main"), &map),
        "非递归根的孙辈不在订阅内"
    );
}

#[test]
fn should_handle_event_matches_any_of_multiple_roots() {
    let map = recursive_info(&[("/repo", true), ("/other/.git", false)]);
    assert!(should_handle_event(Path::new("/repo/x"), &map));
    assert!(should_handle_event(Path::new("/other/.git/index"), &map));
    assert!(!should_handle_event(Path::new("/third/x"), &map));
}

#[test]
fn should_handle_event_rejects_everything_when_no_roots() {
    assert!(!should_handle_event(
        Path::new("/anything"),
        &HashMap::new()
    ));
}

/// flags → `EventKind` 的映射（下游 `classify` 依赖它）。
#[test]
fn translate_flags_maps_file_creation_and_removal() {
    let created = translate_flags(StreamFlags::ITEM_CREATED | StreamFlags::IS_FILE, true);
    assert!(matches!(
        created.first().map(|e| e.kind),
        Some(notify::EventKind::Create(_))
    ));

    let removed = translate_flags(StreamFlags::ITEM_REMOVED | StreamFlags::IS_DIR, true);
    assert!(matches!(
        removed.first().map(|e| e.kind),
        Some(notify::EventKind::Remove(_))
    ));
}

#[test]
fn translate_flags_maps_data_modification() {
    let evs = translate_flags(StreamFlags::ITEM_MODIFIED, true);
    assert!(matches!(
        evs.first().map(|e| e.kind),
        Some(notify::EventKind::Modify(_))
    ));
}

/// `HISTORY_DONE` 是历史事件结束哨兵，不得产生任何 Event。
#[test]
fn translate_flags_drops_history_done_sentinel() {
    assert!(translate_flags(StreamFlags::HISTORY_DONE, true).is_empty());
}

/// 非精确模式只给一个 `Any`，不逐 flag 翻译。
#[test]
fn translate_flags_in_precise_false_yields_single_any() {
    let evs = translate_flags(StreamFlags::ITEM_CREATED, false);
    assert_eq!(evs.len(), 1);
    assert!(matches!(evs[0].kind, notify::EventKind::Any));
}

/// 纯函数：截断到 FSEvents 硬上限，且保留前 N 个（顺序稳定）。
#[test]
fn exclusion_cap_is_applied_at_construction() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let many: Vec<PathBuf> = (0..12).map(|i| root.join(format!("ignored-{i}"))).collect();
    let (tx, _rx) = mpsc::channel::<notify::Result<Event>>();
    let watcher = MacFseventWatcher::with_exclusions(tx, &many).unwrap();
    assert_eq!(watcher.exclusion_paths.len(), MAX_FSEVENT_EXCLUSIONS);
    assert_eq!(watcher.exclusion_paths, many[..MAX_FSEVENT_EXCLUSIONS]);
}

/// 纯状态：重建排除集合替换为新集合，并保留硬上限截断。
#[test]
fn update_exclusions_replaces_set_and_truncates() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let first = root.join("first");
    let many: Vec<PathBuf> = (0..12).map(|i| root.join(format!("ignored-{i}"))).collect();
    let (tx, _rx) = mpsc::channel::<notify::Result<Event>>();
    let mut watcher = MacFseventWatcher::with_exclusions(tx, std::slice::from_ref(&first)).unwrap();

    // 未运行：只更新集合，不触发流重建。
    watcher.update_exclusions(&many);
    assert_eq!(watcher.exclusion_paths.len(), MAX_FSEVENT_EXCLUSIONS);
    assert_eq!(watcher.exclusion_paths, many[..MAX_FSEVENT_EXCLUSIONS]);

    // 相同集合：no-op（不改变既有状态）。
    watcher.update_exclusions(&many);
    assert_eq!(watcher.exclusion_paths, many[..MAX_FSEVENT_EXCLUSIONS]);
}
