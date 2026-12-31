//! 物理排除集合：构造期截断、运行中重建、`FSEventStreamStart` 之前设置。

use fsevent_sys as fs;
use fsevent_sys::core_foundation as cf;
use notify::EventHandler;
use std::collections::HashMap;
use std::path::PathBuf;
use std::ptr;
use std::sync::{Arc, Mutex};

use super::core::MacFseventWatcher;

/// `FSEventStreamSetExclusionPaths` 的硬上限（Apple 头文件："A maximum of 8 directories"）。
pub(in crate::platform::watch_backend) const MAX_FSEVENT_EXCLUSIONS: usize = 8;

impl MacFseventWatcher {
    /// 构造带物理排除集合的后端；唯一可失败的步骤是 CFArray 分配，失败时把 handler 原样
    /// 交还调用方以便回退到 `RecommendedWatcher`。
    pub(in crate::platform::watch_backend) fn with_exclusions<F: EventHandler>(
        event_handler: F,
        exclusions: &[PathBuf],
    ) -> std::result::Result<Self, F> {
        let paths = unsafe {
            cf::CFArrayCreateMutable(cf::kCFAllocatorDefault, 0, &cf::kCFTypeArrayCallBacks)
        };
        if paths.is_null() {
            return Err(event_handler);
        }
        // 硬上限：超过 8 个会令 `FSEventStreamSetExclusionPaths` 失败（Apple 头文件）。
        // 截断只损失成本收益，正确性由 W1 回调过滤兜底。
        if exclusions.len() > MAX_FSEVENT_EXCLUSIONS {
            log::warn!(
                "[WatchBackend] {} exclusion roots exceed FSEvents max {}; only first {} applied \
                 (callback filter still enforces the boundary)",
                exclusions.len(),
                MAX_FSEVENT_EXCLUSIONS,
                MAX_FSEVENT_EXCLUSIONS
            );
        }
        let exclusion_paths: Vec<PathBuf> = exclusions
            .iter()
            .take(MAX_FSEVENT_EXCLUSIONS)
            .cloned()
            .collect();
        // 可观测性（R4）：把「请求几条 / 实际应用几条 / 是否截断」落到日志，
        // 替代下次靠 `sample fseventsd` 反推。挂载期一次，非高频路径。
        // 打印**具体**应用了哪些根：只报数量无法回答「`node_modules` 到底排进去没有」，
        // 而这正是截断时唯一需要知道的信息（R1 排序是否生效的现场证据）。
        log::info!(
            "[WatchBackend] fsevents stream: exclusion_roots={}/{} truncated={} applied={:?}",
            exclusion_paths.len(),
            exclusions.len(),
            exclusions.len() > exclusion_paths.len(),
            exclusion_paths
                .iter()
                .map(|p| {
                    // 打印「父目录/自身」而非裸目录名：多个 `node_modules` 同名
                    // 但位于不同子树（`.mimocode/node_modules` vs
                    // `.opencode/node_modules`），裸名无法区分
                    // 「不同路径同名」与「真的重复」—— 而排查截断时这恰恰是关键。
                    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("?");
                    match p
                        .parent()
                        .and_then(|q| q.file_name())
                        .and_then(|n| n.to_str())
                    {
                        Some(parent) => format!("{parent}/{name}"),
                        None => name.to_string(),
                    }
                })
                .collect::<Vec<_>>()
        );
        Ok(MacFseventWatcher {
            paths,
            exclusion_paths,
            since_when: fs::kFSEventStreamEventIdSinceNow,
            latency: 0.0,
            flags: fs::kFSEventStreamCreateFlagFileEvents | fs::kFSEventStreamCreateFlagNoDefer,
            event_handler: Arc::new(Mutex::new(event_handler)),
            runloop: None,
            recursive_info: HashMap::new(),
        })
    }

    /// 重建物理排除集合：集合变化时在运行中重启流。
    ///
    /// `FSEventStreamSetExclusionPaths` 只在 `FSEventStreamStart` 之前可设置，故必须
    /// `stop` → 更新集合 → `run`（与 `watch_inner` 同构）。集合未变则 no-op，避免无谓重建。
    pub(in crate::platform::watch_backend) fn update_exclusions(&mut self, exclusions: &[PathBuf]) {
        // 与 `with_exclusions` 同款可观测性：截断必须留痕。
        // 规则重载路径（`.gitignore` 变更 → ReloadAll）同样受 8 条硬上限约束，
        // 静默截断会让「新增的 ignored 根为何没被排除」无从排查。
        if exclusions.len() > MAX_FSEVENT_EXCLUSIONS {
            log::warn!(
                "[WatchBackend] {} exclusion roots exceed FSEvents max {} on reload; \
                 only first {} applied (callback filter still enforces the boundary)",
                exclusions.len(),
                MAX_FSEVENT_EXCLUSIONS,
                MAX_FSEVENT_EXCLUSIONS
            );
        }
        let next: Vec<PathBuf> = exclusions
            .iter()
            .take(MAX_FSEVENT_EXCLUSIONS)
            .cloned()
            .collect();
        if next == self.exclusion_paths {
            return;
        }
        self.exclusion_paths = next;
        if self.is_running() {
            self.stop();
            let _ = self.run();
        }
    }

    /// W2 核心：在 `FSEventStreamStart` **之前**为流设置物理排除集合。
    pub(super) fn apply_exclusion_paths(stream: fs::FSEventStreamRef, exclusions: &[PathBuf]) {
        if exclusions.is_empty() || stream.is_null() {
            return;
        }
        unsafe {
            let array =
                cf::CFArrayCreateMutable(cf::kCFAllocatorDefault, 0, &cf::kCFTypeArrayCallBacks);
            if array.is_null() {
                log::warn!(
                    "[WatchBackend] failed to allocate exclusion CFArray; \
                     ignored subtrees will be filtered in callback instead"
                );
                return;
            }
            for path in exclusions {
                let Some(s) = path.to_str() else {
                    continue;
                };
                let mut err: cf::CFErrorRef = ptr::null_mut();
                let cf_str = cf::str_path_to_cfstring_ref(s, &mut err);
                if cf_str.is_null() {
                    if !err.is_null() {
                        cf::CFRelease(err as cf::CFRef);
                    }
                    log::debug!(
                        "[WatchBackend] exclusion path not resolvable: {}",
                        path.display()
                    );
                    continue;
                }
                cf::CFArrayAppendValue(array, cf_str);
                cf::CFRelease(cf_str);
            }
            if cf::CFArrayGetCount(array) > 0 {
                let ok = fs::FSEventStreamSetExclusionPaths(stream, array);
                if ok == 0 {
                    log::warn!(
                        "[WatchBackend] FSEventStreamSetExclusionPaths failed; \
                         ignored subtrees will be filtered in callback instead"
                    );
                }
            }
            cf::CFRelease(array);
        }
    }
}
