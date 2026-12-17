# T6 Implement

1. **R1**：改 `common/file/reader.rs`（OversizePolicy + const）、`file/commands.rs`、各调用方字段；
   reader 单测；前端 `fileLimits.ts` + 替换 3 处字面量 + fallback 测试。
2. **R2**：`project/commands.rs refresh_git_info`、`session/commands.rs save_config`、
   `lsp/commands.rs lsp_get_server_logs` 异步化（AppHandle/Arc + spawn_blocking）；cargo check/test。
3. **R3**：新增 `shared/utils/gitStatusSnapshotBus.ts` + 单测；4 个消费点迁移；跑相关 vitest。
4. **R4**：改 `drainLoop.ts` + `drainLoop.test.ts`；`TerminalViewBase` 切片写入 + pause/detach 接线；
   必要时 `terminalCache.ts` CacheEntry 增加 `drainControl` 字段。
5. 验证：`pnpm check:quick`、相关 Rust 测试（`cargo test --lib file::` 等）、editor/git/terminal vitest。
