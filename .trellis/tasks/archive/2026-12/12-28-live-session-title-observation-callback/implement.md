# Implement — 实时会话标题观察与回调更新

- [x] 1. `conversation/manager.rs`：加 observer 端口、统一 cache 写入助手、标题候选带 source、`update_meta`/hydrate 通知；补单测。
- [x] 2. `live_sessions/registry.rs` + `entry.rs` + `cursor.rs`：`set_title_for_native`、`resolve_hook_session`、`last_input_seq` 与 `input_seq`；补单测。
- [x] 3. `live_sessions/wiring/hooks.rs`：source 参数、`HookProcessEnv` 兜底归属、门禁测试；`agent/boot.rs` 接线 observer 与 `emit_changed`。
- [x] 4. `common/agent/descriptor.rs`：`HookProcessEnv` 字段（Codex SharedDaemon）；补数据测试。
- [x] 5. `agent/hooks/templates/neeko-pi-status.ts` + `ingest/event.rs`：`agent_start` 带 topic、`session_info_changed` → `title_changed`；补模板契约测试。
- [x] 6. 同步 spec（agent-hooks-domain / live-sessions-state / session-title-domain / conversation-adapter / agent-chat-transports 相关契约）。
- [x] 7. 跑目标测试与 `pnpm check:quick`。

验证命令：
- `cargo test --manifest-path src-tauri/Cargo.toml live_sessions::`
- `cargo test --manifest-path src-tauri/Cargo.toml conversation::`
- `cargo test --manifest-path src-tauri/Cargo.toml agent::hooks::templates`
- `pnpm check:quick`

回滚点：observer 端口为可选注入；HookProcessEnv 兜底仅数据声明；last_input_seq 非持久化。
