//! 流生命周期：挂载 / 卸载、runloop 线程、`Watcher` 与 `Drop` 实现。

use fsevent_sys as fs;
use fsevent_sys::core_foundation as cf;
use notify::{Config, Error, EventHandler, RecursiveMode, Result, Watcher, WatcherKind};
use std::os::raw;
use std::path::Path;
use std::ptr;
use std::thread;

use super::callback::{callback, release_context, StreamContextInfo};
use super::core::MacFseventWatcher;

extern "C" {
    /// 运行循环是否处于等待状态（fsevent-sys 未暴露，notify 亦自声明）。
    fn CFRunLoopIsWaiting(runloop: cf::CFRunLoopRef) -> cf::Boolean;
}

impl MacFseventWatcher {
    fn watch_inner(&mut self, path: &Path, recursive_mode: RecursiveMode) -> Result<()> {
        self.stop();
        let result = self.append_path(path, recursive_mode);
        // 空 path 列表不算错：忽略 run() 的错误，与 notify 一致。
        let _ = self.run();
        result
    }

    fn unwatch_inner(&mut self, path: &Path) -> Result<()> {
        self.stop();
        let result = self.remove_path(path);
        let _ = self.run();
        result
    }

    #[inline]
    pub(super) const fn is_running(&self) -> bool {
        self.runloop.is_some()
    }

    pub(super) fn stop(&mut self) {
        if !self.is_running() {
            return;
        }

        if let Some((runloop, thread_handle)) = self.runloop.take() {
            unsafe {
                let runloop = runloop as *mut raw::c_void;

                while CFRunLoopIsWaiting(runloop) == 0 {
                    thread::yield_now();
                }

                cf::CFRunLoopStop(runloop);
            }

            let _ = thread_handle.join();
        }
    }

    fn remove_path(&mut self, path: &Path) -> Result<()> {
        let Some(str_path) = path.to_str() else {
            return Err(Error::generic("non-UTF-8 path cannot be watched"));
        };
        unsafe {
            let mut err: cf::CFErrorRef = ptr::null_mut();
            let cf_path = cf::str_path_to_cfstring_ref(str_path, &mut err);
            if cf_path.is_null() {
                if !err.is_null() {
                    cf::CFRelease(err as cf::CFRef);
                }
                return Err(Error::watch_not_found().add_path(path.into()));
            }

            let mut to_remove = Vec::new();
            for idx in 0..cf::CFArrayGetCount(self.paths) {
                let item = cf::CFArrayGetValueAtIndex(self.paths, idx);
                if cf::CFStringCompare(item, cf_path, cf::kCFCompareCaseInsensitive)
                    == cf::kCFCompareEqualTo
                {
                    to_remove.push(idx);
                }
            }

            cf::CFRelease(cf_path);

            for idx in to_remove.iter().rev() {
                cf::CFArrayRemoveValueAtIndex(self.paths, *idx);
            }
        }
        let p = if let Ok(canonicalized_path) = path.canonicalize() {
            canonicalized_path
        } else {
            path.to_owned()
        };
        match self.recursive_info.remove(&p) {
            Some(_) => Ok(()),
            None => Err(Error::watch_not_found()),
        }
    }

    // https://github.com/thibaudgg/rb-fsevent/blob/master/ext/fsevent_watch/main.c
    fn append_path(&mut self, path: &Path, recursive_mode: RecursiveMode) -> Result<()> {
        if !path.exists() {
            return Err(Error::path_not_found().add_path(path.into()));
        }
        let canonical_path = path.to_path_buf().canonicalize()?;
        let Some(str_path) = path.to_str() else {
            return Err(Error::generic("non-UTF-8 path cannot be watched"));
        };
        unsafe {
            let mut err: cf::CFErrorRef = ptr::null_mut();
            let cf_path = cf::str_path_to_cfstring_ref(str_path, &mut err);
            if cf_path.is_null() {
                if !err.is_null() {
                    cf::CFRelease(err as cf::CFRef);
                }
                return Err(Error::path_not_found().add_path(path.into()));
            }
            cf::CFArrayAppendValue(self.paths, cf_path);
            cf::CFRelease(cf_path);
        }
        self.recursive_info
            .insert(canonical_path, recursive_mode == RecursiveMode::Recursive);
        Ok(())
    }

    pub(super) fn run(&mut self) -> Result<()> {
        if unsafe { cf::CFArrayGetCount(self.paths) } == 0 {
            return Err(Error::path_not_found());
        }

        // context 由 stream 持有，流释放时经 release_context 回收。
        let context = Box::into_raw(Box::new(StreamContextInfo {
            event_handler: self.event_handler.clone(),
            recursive_info: self.recursive_info.clone(),
        }));

        let stream_context = fs::FSEventStreamContext {
            version: 0,
            info: context as *mut libc::c_void,
            retain: None,
            release: Some(release_context),
            copy_description: None,
        };

        let stream = unsafe {
            fs::FSEventStreamCreate(
                cf::kCFAllocatorDefault,
                callback,
                &stream_context,
                self.paths,
                self.since_when,
                self.latency,
                self.flags,
            )
        };

        if stream.is_null() {
            // 流创建失败 ⇒ context 不会被 retain/release，需手工回收。
            unsafe { drop(Box::from_raw(context)) };
            return Err(Error::generic("FSEventStreamCreate failed"));
        }

        // 关键顺序：排除集合必须在 FSEventStreamStart 之前设置。
        Self::apply_exclusion_paths(stream, &self.exclusion_paths);

        // CFRef 可跨线程移动（Apple 线程安全约定）。
        struct CfSendWrapper(cf::CFRef);
        unsafe impl Send for CfSendWrapper {}

        let raw_stream = stream;
        let stream = CfSendWrapper(stream);
        let (rl_tx, rl_rx) = std::sync::mpsc::channel::<CfSendWrapper>();

        let thread_handle = thread::Builder::new()
            .name("neeko-fsevents-loop".to_string())
            .spawn(move || {
                // 强制捕获整个 wrapper：Rust 2021 精确捕获会把 `stream.0` 拆成
                // 裸 `*mut c_void` 字段（!Send），这行让捕获的是 `CfSendWrapper`（Send）。
                let _ = &stream;
                let stream = stream.0;

                unsafe {
                    let cur_runloop = cf::CFRunLoopGetCurrent();

                    fs::FSEventStreamScheduleWithRunLoop(
                        stream,
                        cur_runloop,
                        cf::kCFRunLoopDefaultMode,
                    );
                    if fs::FSEventStreamStart(stream) == 0 {
                        log::warn!("[WatchBackend] FSEventStreamStart returned false");
                    }

                    let _ = rl_tx.send(CfSendWrapper(cur_runloop));

                    cf::CFRunLoopRun();
                    fs::FSEventStreamStop(stream);
                    fs::FSEventStreamInvalidate(stream);
                    fs::FSEventStreamRelease(stream);
                }
            });

        let thread_handle = match thread_handle {
            Ok(handle) => handle,
            Err(e) => {
                // spawn 失败：流尚未 schedule/start，直接回收（context 由 release_context 回收）。
                unsafe {
                    fs::FSEventStreamInvalidate(raw_stream);
                    fs::FSEventStreamRelease(raw_stream);
                }
                return Err(Error::io(e));
            }
        };

        // 阻塞直到 runloop 被回传。
        match rl_rx.recv() {
            Ok(runloop) => {
                self.runloop = Some((runloop.0, thread_handle));
                Ok(())
            }
            Err(_) => {
                let _ = thread_handle.join();
                Err(Error::generic("fsevents runloop thread terminated early"))
            }
        }
    }
}

impl Watcher for MacFseventWatcher {
    /// 无排除集合的默认构造（需要排除时请用 [`Self::with_exclusions`]）。
    fn new<F: EventHandler>(event_handler: F, _config: Config) -> Result<Self> {
        Self::with_exclusions(event_handler, &[])
            .map_err(|_| Error::generic("failed to allocate FSEvents path array"))
    }

    fn watch(&mut self, path: &Path, recursive_mode: RecursiveMode) -> Result<()> {
        self.watch_inner(path, recursive_mode)
    }

    fn unwatch(&mut self, path: &Path) -> Result<()> {
        self.unwatch_inner(path)
    }

    /// FSEvents 本就忽略 notify 的 `Config`（与上游一致，恒返回 `false`）。
    fn configure(&mut self, _config: Config) -> Result<bool> {
        Ok(false)
    }

    fn kind() -> WatcherKind {
        WatcherKind::Fsevent
    }
}

impl Drop for MacFseventWatcher {
    fn drop(&mut self) {
        self.stop();
        unsafe {
            if !self.paths.is_null() {
                cf::CFRelease(self.paths);
            }
        }
    }
}
