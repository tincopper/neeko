# T6 IPC 大载荷与主线程阻塞收口

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`（对应审计 `analysis.md` §A/§E）

## Goal

按审计结论收口 IPC 层的结构性问题：越界大载荷（红线 4）、同步 command 阻塞主线程、
事件扇出重复 IPC、终端 drain 冗余与隐藏会话常驻。

## Requirements

- R1 **红线 4：`read_file_content` 单次返回 ≤2MB**（`src-tauri/src/file/commands.rs:155-171`）：
  超限改分页/二进制流或前端按需分块，附后端 + 前端单测与超限路径测试。
- R2 **同步 `#[tauri::command]` 异步化**：`refresh_git_info` / `save_config` / `lsp_get_server_logs`
  等重 IO 命令移入 `spawn_blocking`/async（遵守红线 3）。
- R3 **`git-status-snapshot` 监听者收敛**（4 → 1）：单一订阅/分发层，避免大快照 ×4 序列化。
- R4 **终端 drain 收敛**：去掉每 chunk 额外 `terminal_drain`（单 chunk 字节上限内合并）；
  隐藏/非活动终端不常驻 drain（复用可见性/会话态，不破坏 long-poll 协议与 credit 语义）。
- R5 审计 §A 其余 P1 项（`refresh_git_info` 等）逐项确认/落单。

## Acceptance Criteria

- [x] `read_file_content` 超限行为有单测（后端 `reader.rs` EmptyContent 文本/二进制 2 条；前端 oversized 兜底既有测试）
- [x] 目标同步 command 不再阻塞主线程：`refresh_git_info`/`save_config`/`load_config`/`save_session`/`load_session`/`lsp_get_server_logs` 均 async + `run_blocking_result`（AppHandle/克隆 manager，无跨 await 持锁）
- [x] `git-status-snapshot` 订阅收敛为 1 个 IPC 监听（`gitStatusSnapshotBus` + 4 条单测；4 个消费点迁移）
- [x] 终端 drain 冗余 IPC 消除（long-poll 不再每 chunk 调 `terminal_drain`，改自身背压闸）+ 64KB 切片写入 + 隐藏终端 pause/detach 尾态；`drainLoop` 23 条测试全绿
- [x] `pnpm check:quick`（47 护栏）通过；Rust `common::file::reader` 34 条测试通过；前端 editor/git/terminal/shared/styles 356 文件 3552 测试通过

## 实现记录（2026-12-17）

- R1：`common/file/reader.rs` 新增 `OversizePolicy::{Reject, EmptyContent}` 与 `MAX_EDITABLE_FILE_BYTES=512KB`；
  `read_file_content` 用 EmptyContent（仍检测二进制）；前端 `shared/utils/fileLimits.ts` 统一常量 + `isEditableFile`。
- R2：命令保持前端参数/返回不变（仅内部改 async + 阻塞池）；`refresh_git_info`/`save_session` 用
  `AppHandle` 在阻塞线程取 `AppStateWrapper`，`save_config`/`load_config`/`load_session`/`lsp_get_server_logs`
  克隆 `StorageManager`/`Arc<LspManager>` 进闭包。
- R3：`shared/utils/gitStatusSnapshotBus.ts`（单 listener + refcount fan-out + `__reset` 测试钩子）；
  消费点 `useGitStatusEventsSync`/`useGitChangeEditor`/`useConflictStages`/`useDiffData`。
- R4：`drainLoop.ts` 长轮询去掉 `inner.onWake()` 额外 drain，背压/暂停闸内置循环；新增 `pause()/resume()`；
  `terminalWritePipeline.ts`（64KB 切片 + `pendingWrites` + stall 哨兵，从 TerminalViewBase 抽出并下调基线 537→522）；
  `TerminalViewBase` cleanup 暂停 drain + `detachTerminalSession(true)`，复用挂载 resume + `detachTerminalSession(false)`。

## Notes

逐项拆子任务执行亦可；每项改动独立验证、独立回滚。
