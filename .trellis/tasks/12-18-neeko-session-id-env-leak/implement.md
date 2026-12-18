# 实施计划：会话身份 env 边界授权与默认清洗

## 准备（TDD：先 Red）

1. 在 `src-tauri/src/common/identity_env.rs` 写常量与 `AMBIENT_KEYS` + 键单测；在 `common/mod.rs` 挂模块。
2. 为 `common::executor::local` 写 Red 测试：在串行锁内设置父进程 `NEEKO_SESSION_ID`（测试专用 key/value），
   经 `exec::collect_with` 起一个打印该 env 的子进程，断言默认被剥除；显式 env 传值时断言显式值生效。
   注意跨平台 shell 形态走既有平台 helper（`sh -c` / `cmd /C` 由 `platform::shell_launch` 提供，禁止手拼）。
3. 为 `agent::chat::adapter::chat_process_env` 写 Red 单测：base env 含 `NEEKO_SESSION_ID=spoof` 时结果里
   `NEEKO_SESSION_ID == ctx.session_id` 且只出现一次；base 其他键保留。
4. 为 `common::identity_env` 常量与 `live_sessions::SESSION_ID_ENV`、
   `agent::team::identity::env::TEAM_*` 同源写断言。

## 实现

5. `common/identity_env.rs`：定义 6 个键常量 + `AMBIENT_KEYS` + 测试。
6. re-export 改造：
   - `live_sessions/env.rs`：`SESSION_ID_ENV` 改为 re-export `common::identity_env::NEEKO_SESSION_ID`；
     保留原有文档语义，模板测试常量路径不变。
   - `agent/team/identity/env.rs`：`TEAM_*` 常量改为 re-export 对应 common 常量。
7. `common/executor/local.rs`：`spawn_with`、`spawn_detached` 在 `Command` 上先对 `AMBIENT_KEYS`
   `env_remove`，再应用显式 env；`common/executor/wsl.rs` 的 `wsl.exe` spawn 同步剥除。
8. `terminal/manager.rs`：
   - local `CommandBuilder`：先 `env_remove` 全部 `AMBIENT_KEYS`；写 `TERM`/`COLORTERM`/locale；
     应用 `extra_env`；**最后**写 `NEEKO_SESSION_ID = id`（确保内部身份权威）。
   - WSL `CommandBuilder::new("wsl.exe")`：先 `env_remove` 全部 `AMBIENT_KEYS`。
   - 更新 `create_session` 文档注释（`extra_env` 优先级说明）。
9. `agent/chat/adapter.rs`：新增并导出 `chat_process_env(ctx, base)`（用户 env 在前、会话身份最后）。
10. 接入各 adapter spawn：
    - `adapter/pi_rpc/adapter.rs` + `process.rs`：会话 spawn 路径传 `chat_process_env`；命令查询 spawn 不带身份。
    - `adapter/acp.rs`（`AcpIo::Spawn`）：用 `chat_process_env`。
    - `adapter/deepseek.rs`：用 `chat_process_env`。
    - `adapter/opencode/connection.rs` / `adapter.rs`：不加身份；补一行注释说明共享进程不能带单会话 id
      （依赖执行层默认清洗）。
11. 补/调测试：
    - `common/identity_env` 常量与键表测试；
    - executor 默认剥离 + 显式覆盖集成测试；
    - `chat_process_env` 优先级测试；
    - 终端 env 顺序相关既有测试（如 `terminal/manager` / `services` 中的注入测试）更新/补断言；
    - hook 归因不变量回归：确保既有 `wiring::hooks` 测试仍绿。
12. 若 spec 文档需要同步：更新 `.trellis/spec/backend/agent-hooks-domain.md` /
    `command-execution.md` 中身份 env 的边界授权契约段落（按仓库规范收尾时同步）。

## 验证

- 定向单测（红绿观察，非门禁）：
  `cargo test --manifest-path src-tauri/Cargo.toml identity_env`
  `cargo test --manifest-path src-tauri/Cargo.toml chat_process_env`
  `cargo test --manifest-path src-tauri/Cargo.toml executor`（按实际 test 过滤器名微调）
- 收尾跑一次：`pnpm check:quick`
- 人工/日志验收：从带 `NEEKO_SESSION_ID=<某个 neeko 终端 id>` 的终端启动 dev；
  在另一个项目触发选区 agent-chat；确认日志不出现 `hook ... for <该终端 id>`，该终端行标题/状态不变。

## 风险与回滚点

- 每个 adapter 接入点单独提交/检查，若某 adapter 编译或测试失败可只回退该点；
- 不改 schema / 不删数据，整体单 commit 可回滚。
