//! `MacFseventWatcher` 类型定义：字段、`Debug`、线程标记。
//!

use fsevent_sys as fs;
use fsevent_sys::core_foundation as cf;
use notify::EventHandler;
use std::collections::HashMap;
use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;

/// 基于 FSEvents 的 `Watcher` 实现（递归 + 可配置子树排除）。
pub struct MacFseventWatcher {
    pub(super) paths: cf::CFMutableArrayRef,
    /// 物理排除集合（在 `FSEventStreamStart` 之前设置；硬上限见 [`super::exclusions::MAX_FSEVENT_EXCLUSIONS`]）。
    pub(super) exclusion_paths: Vec<PathBuf>,
    pub(super) since_when: fs::FSEventStreamEventId,
    pub(super) latency: cf::CFTimeInterval,
    pub(super) flags: fs::FSEventStreamCreateFlags,
    pub(super) event_handler: Arc<Mutex<dyn EventHandler>>,
    pub(super) runloop: Option<(cf::CFRunLoopRef, thread::JoinHandle<()>)>,
    pub(super) recursive_info: HashMap<PathBuf, bool>,
}

impl fmt::Debug for MacFseventWatcher {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.debug_struct("MacFseventWatcher")
            .field("paths", &self.paths)
            .field("since_when", &self.since_when)
            .field("latency", &self.latency)
            .field("flags", &self.flags)
            .field("event_handler", &Arc::as_ptr(&self.event_handler))
            .field("runloop", &self.runloop)
            .field("recursive_info", &self.recursive_info)
            .finish()
    }
}

// CFMutableArrayRef 是 `*mut c_void`，因此本类型默认非 Send/Sync。
// Send：指针只在拥有者的线程中使用（runloop 线程只持 stream，不碰 paths）。
unsafe impl Send for MacFseventWatcher {}
// Sync：所有修改可变状态的方法都取 `&mut self`。
unsafe impl Sync for MacFseventWatcher {}
