# T6 Design — IPC 大载荷与主线程阻塞收口

## R1 `read_file_content` 上限（红线 4）

- 现状：`FileReadRequest.max_bytes: None` → 单个 JSON 响应可无限大；前端 512KB 判定在读完之后。
- 后端：
  - `common/file/reader.rs` 新增 `OversizePolicy { Reject, EmptyContent }` 字段 `oversize`
    （默认所有既有调用方 `Reject`，行为不变）；
  - `read_file_content` 用 `max_bytes: Some(MAX_EDITABLE_FILE_BYTES=512*1024)` + `EmptyContent`：
    超限时 Local/Shell 都仍做二进制探测（`is_binary` 保留，图片/二进制大文件兜底不变），
    `content: ""`、`size` 为真实字节数；
  - 前端 `FileEditorFallback` 的 `size > 512KB` 判定 → `oversized` 只读占位；`is_binary` 优先。
- 前端：新增 `src/shared/utils/fileLimits.ts` 统一 `MAX_EDITABLE_FILE_BYTES`（替换 3 处字面量）。
- 测试：`reader.rs` 增加 EmptyContent 超限（文本 → 空 content + size；二进制 → is_binary=true）；
  前端 `fileEditorFallbackKind` 覆盖超大文本走 oversized。

## R2 同步 `#[tauri::command]` 异步化

| 命令 | 现状 | 改法 |
| --- | --- | --- |
| `refresh_git_info` | 同步持 `project_manager` 锁 + libgit2 `Repository::open` | 改 `async` + `AppHandle`：`spawn_blocking` 内 `app.state::<AppStateWrapper>()` 取锁并刷新；禁止跨 await 持锁 |
| `save_config` | 同步磁盘写 + LSP 设置应用 + 菜单同步 | 磁盘写进 `spawn_blocking`（`StorageManager` 是 Clone PathBuf）；随后 LSP 设置应用（快）与菜单同步保持主路径；`apply_settings_from_json` 若需锁则仍同步短临界 |
| `lsp_get_server_logs` | 同步 snapshot_logs（500 条/bytes 上限） | 改 `async` + `spawn_blocking`（`Arc<LspManager>` clone 进闭包）或读路径短锁；优先 `Arc::clone(&state.lsp_manager)` 传入 `spawn_blocking` |

- 对齐 `updater_install_and_restart` 的 `AppHandle` + `tauri::async_runtime::spawn_blocking` 先例。
- 前端调用签名不变（tauri command 名/参数/返回一致）。
- 测试：cargo check/clippy + 既有相关测试；审阅无跨 await 持锁。

## R3 `git-status-snapshot` 监听收敛（4 → 1）

- 新增共享总线 `src/shared/utils/gitStatusSnapshotBus.ts`：
  - `subscribeGitStatusSnapshot(handler): () => void`；
  - 首个订阅者注册唯一 `listen(GIT_STATUS_SNAPSHOT_EVENT)`，fan-out payload 给当前 handlers；
  - 最后一个退订时 unlisten；listen pending 期间全部退订则解析后立即 un；测试重置钩子。
- 4 个消费点改走总线：`useGitStatusEventsSync`、`useGitChangeEditor`、`useConflictStages`、`useDiffData`。
- 测试：新增 `gitStatusSnapshotBus.test.ts`（4 订阅 1 listen、fanout、退订清理、重新订阅）；
  既有 4 个 hook 测试适配（仍触发同一 mock listener）。

## R4 终端 drain 收敛

- `createLongPollScheduler` 去掉 `inner.onWake()` 引起的每 chunk 额外 `terminal_drain`：
  - 循环直接 `drainWait → write → 下一次 drainWait`（wait 非空立即返回，语义等价）；
  - 背压门控移到长轮询循环自身：`pendingWrites >= MAX_IN_FLIGHT_WRITES` 时暂停等待，
    `onWriteDigested` 压力下降后续拉（不再走 `drain`）；
  - `drain` 仅保留给 polling 回退路径；`onWake` 保留为兼容 no-op/触发 resume。
- `writeChunk` 按 `MAX_WRITE_CHUNK_BYTES = 64KB` 切片写入 xterm（每个切片计入 `pendingWrites`，
  门闸与 stall 哨兵语义保持，单批内存上界从 8×512KB 降到 8×64KB 量级）。
- 隐藏终端暂停 drain：
  - `DrainScheduler` 增加 `pause()/resume()`：暂停期间不再发起新的 `drainWait`（已挂起的一次可完成，
    最多写一块），恢复后立即续拉；
  - `TerminalViewBase` cleanup（tab 切走/卸载）对 entry：`detachTerminalSession(sessionId, true)`
    （后端切分离尾态防 PTY 背压堵死）+ `scheduler.pause()`；remount 复用 entry 时
    `detachTerminalSession(sessionId, false)` + `scheduler.resume()`；scheduler 句柄挂在 entry 上
    （`drainControl`）供复用路径访问。
- 测试：`drainLoop.test.ts` 更新（long-poll 不再调用 `drain`；背压恢复走 `drainWait`；pause/resume）；
  TerminalView 相关测试（如存在）保持绿。
