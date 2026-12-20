# P1 实施计划：Debug Attempt Contracts / State Machine / Registry

## 变更边界

最小行为缺口：当前没有后端可验证的 Debug attempt 领域对象，Rerun/构建/会话生命周期只能由前端闭包和多个局部 guard 表达。

真实归属：attempt 生命周期属于 `src-tauri/src/dap` 的后端 Debug Domain；它需要与现有 `SessionRegistry` 并列，但不替代 DAP session ownership。

本批预期修改：

- 新增 `src-tauri/src/dap/attempts/mod.rs`
- 新增 `src-tauri/src/dap/attempts/types.rs`
- 新增 `src-tauri/src/dap/attempts/state_machine.rs`
- 新增 `src-tauri/src/dap/attempts/registry.rs`
- 修改 `src-tauri/src/dap/mod.rs` 聚合 attempts
- 如需最小公开门面，修改 `src-tauri/src/dap/manager.rs` 仅增加 attempts 的委托；不接入生产命令
- 在对应模块补 Rust 单元测试

明确不做：

- 不迁移 Rust/Go/Java build provider；
- 不新增/修改 Tauri command；
- 不改变前端 Debug 入口和现有 rerun 行为；
- 不改变 DAP session 状态机、breakpoint service 或 source navigation；
- 不持久化 attempt；P1 只做内存领域模型；
- 不把 attempt registry 变成第二份 session registry。

## 实施顺序

1. 定义 serde DTO、枚举、错误类型，确认 camelCase wire shape 与旧域类型不冲突。
2. 实现纯 `transition(current, event)`：合法转换、非法转换、terminal sticky、session id 前置条件。
3. 实现 `AttemptRegistry`：per-project 全量 observable history、request seq、insert/update/retry、短锁临界区。
4. 在 `dap/mod.rs` 添加模块声明与公开 re-export；保持 mod.rs 纯声明/re-export。
5. 只在确有生产调用方时给 `DapManager` 增加最小 facade；否则保持 attempts 模块内部可测，避免无调用 public API。
6. 补测试：serde roundtrip、状态转换表、非法转换、terminal sticky、每 request seq、retry 不删除旧 attempt、project isolation、全部 attempts 可见。
7. 运行单个 Rust 测试观察 Red/Green，再跑 `pnpm check:quick`；改 `.rs` 时声明该命令不运行 cargo test，另跑受影响的 cargo test filter。

## 验收

- 新增 attempt 代码不依赖 Tauri。
- 不存在跨 await 持锁。
- 终态不能被迟到事件复活。
- retry 创建新 attempt，旧 attempt 保留为 Cancelled/terminal history。
- 不同 project 的 attempt 互不影响。
- `cargo fmt --check`、clippy 和相关 cargo tests 通过。
- 现有前端/后端行为测试不受影响。

## 回滚

P1 只新增模块；回滚时删除 attempts 模块及 `dap/mod.rs` 声明即可，不影响现有启动链和 IPC。
