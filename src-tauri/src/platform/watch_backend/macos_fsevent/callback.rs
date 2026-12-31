//! FSEventStream 回调入口：`StreamContextInfo` 的 FFI 生命周期与事件派发。

use fsevent_sys as fs;
use notify::EventHandler;
use std::collections::HashMap;
use std::ffi::CStr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use super::filter::should_handle_event;
use super::flags::{translate_flags, StreamFlags};

pub(super) struct StreamContextInfo {
    pub(super) event_handler: Arc<Mutex<dyn EventHandler>>,
    pub(super) recursive_info: HashMap<PathBuf, bool>,
}

// FSEventStreamContext 的 release 回调：流释放时回收 context。
pub(super) extern "C" fn release_context(info: *const libc::c_void) {
    // Safety: `release` 只在流 dealloc 时被调用一次，`info` 必然来自本文件的 `Box::into_raw`。
    unsafe {
        drop(Box::from_raw(
            info as *const StreamContextInfo as *mut StreamContextInfo,
        ));
    }
}

pub(super) extern "C" fn callback(
    stream_ref: fs::FSEventStreamRef,
    info: *mut libc::c_void,
    num_events: libc::size_t,
    event_paths: *mut libc::c_void,
    event_flags: *const fs::FSEventStreamEventFlags,
    event_ids: *const fs::FSEventStreamEventId,
) {
    unsafe {
        callback_impl(
            stream_ref,
            info,
            num_events,
            event_paths,
            event_flags,
            event_ids,
        );
    }
}

unsafe fn callback_impl(
    _stream_ref: fs::FSEventStreamRef,
    info: *mut libc::c_void,
    num_events: libc::size_t,
    event_paths: *mut libc::c_void,
    event_flags: *const fs::FSEventStreamEventFlags,
    _event_ids: *const fs::FSEventStreamEventId,
) {
    let event_paths = event_paths as *const *const libc::c_char;
    let info = info as *const StreamContextInfo;
    let event_handler = &(*info).event_handler;

    for p in 0..num_events {
        let Ok(path) = CStr::from_ptr(*event_paths.add(p)).to_str() else {
            continue;
        };
        let path = PathBuf::from(path);

        let flag = *event_flags.add(p);
        let flag = StreamFlags::from_bits_truncate(flag);

        if !should_handle_event(&path, &(*info).recursive_info) {
            continue;
        }

        for ev in translate_flags(flag, true) {
            let ev = ev.add_path(path.clone());
            let mut event_handler = match event_handler.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            event_handler.handle_event(Ok(ev));
        }
    }
}
