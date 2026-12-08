# Implement — 执行计划

> 本任务已实施完毕（改动在工作树，未提交）。下面按**实际执行顺序**记录，含每步的验证方式。

## 批 1 — 连接身份与池骨架

- [x] 1.1 `connection/{types,model}.rs`：`AuthMethod` 加 `Hash`（两份重复定义都加）。
      `Hash` 是 `ConnectionKey` 派生的前提；`auth` 必须能作 HashMap key。
- [x] 1.2 新建 `common/executor/ssh_pool.rs`：
      - `ConnectionKey`（`host` / `port` / `username` / `auth`，全参与身份）
      - `Pooled { handle: Arc<Handle<Client>>, last_used: Instant }`
      - `ConnectionPool { entries: Mutex<HashMap<..>>, idle_timeout }`
      - `shared()` 进程级单例（`LazyLock`）
- [x] 1.3 `common/executor/mod.rs`：`mod ssh_pool;` + `pub use ssh_pool::{ConnectionKey, ConnectionPool};`

**Gate G1**：`cargo build` 通过；池的身份测试 3 条绿。

## 批 2 — acquire 三件套

- [x] 2.1 `sweep_idle()` + 纯函数 `is_fresh(last_used, now, idle_timeout)`
      （抽纯函数的理由：`Handle` 无公开无连接构造器，测条目就得建真实连接）。
- [x] 2.2 `live_entry(key)`：命中且 `!is_closed()` 则复用并刷新 `last_used`；
      已关闭则**摘除**后返回 `None`（让调用方重建）。
- [x] 2.3 `acquire()`：`sweep_idle` → `live_entry` → 锁外 `connect_and_authenticate` → 落池。
- [x] 2.4 `touch` / `remove` / `clear` / `len` / `is_empty`。
- [x] 2.5 锁中毒容忍继续 + warn（对齐 `common/terminal/locks.rs::lock_warn` 语义）。

**Gate G2**：回收判据测试绿（含「恰好等于阈值即超时」边界）。

## 批 3 — 接上执行器

- [x] 3.1 `ssh_auth.rs` 新增 `PoolError { MissingCredentials, Connect }`，
      `connect_and_authenticate` 的错误经 `map_err(PoolError::from)` 上浮。
- [x] 3.2 `ssh.rs::spawn_login_script`：用 `pool::shared().acquire(&key)` 替换每次建连；
      去掉 `Mutex<Handle>` 包裹（`Handle` 方法是 `&self`）。
- [x] 3.3 `kill_for` 签名从 `Arc<Mutex<Handle>>` 简化为 `Arc<Handle>`。
- [x] 3.4 **`wait_from_watch` 语义反转**：命令结束不再 `disconnect`，改为 `touch`。
      这是本任务最容易搞错的一步 —— 旧代码的 `disconnect` 是「一次一连接」模型的必需品，
      保留它会让共享连接被第一条结束的命令掐断。

**Gate G3**：`cargo test` 全绿；`cargo clippy --all-targets -D warnings` 干净。

## 批 4 — 端到端验证（探针，验完即删）

- [x] 4.1 冷热路径：冷 325ms / 热 8.9ms（10 条 88ms）。
- [x] 4.2 打开项目：220ms，新增 1 个远端会话（`sessions 3 -> 4`）。
- [x] 4.3 自愈：远端杀掉自身 `sshd-session` 后，下一条命令仍 `Ok`。

**Gate G4**：三项实测数据与 PRD 表格一致。

## 收尾

- [x] `cargo test`：3671 + 125 passed。
- [x] `python3 tools/guards/run.py run --stage local --suite lint`：45/45 通过。
- [x] 提交：`04ef0350`（实现）+ `e7aff14d`（文档 + spec）。
- [x] spec 同步：`.trellis/spec/backend/command-execution.md` §6「SSH 连接复用」。

## 回滚点

| 回滚 | 操作 | 影响 |
|---|---|---|
| 批 3 失败 | revert 该批 | 回到「每条命令一次握手」，功能不变，只是慢且泄漏会话 |
| 批 2 失败 | 保留批 1（未被消费） | 无行为变化 |
| 需要临时禁用池化 | 把 `spawn_login_script` 改回直接 `connect_and_authenticate` | 一处改动，语义回到旧模型（但**必须**同时恢复 `wait_from_watch` 里的 `disconnect`，否则泄漏会话） |

## 已知未做（明确记录，避免被当成遗漏）

1. **多连接池化**：`MaxSessions 10` 限制单连接的并发 channel。当前 git 负载是串行的，
   未触及上限；若将来出现 >10 同主机并发命令，需要「每身份 N 条连接」的池。
2. **`connection/{types,model}.rs` 两份重复定义**：本任务两份都加了 `Hash`，合并是独立清理。
3. **`terminal/remote.rs` 的 PTY 会话**未接入池：它本来就是「一条用户会话一条连接」，
   生命周期由开关决定，池化没有收益且会引入「用户关了终端但连接还热着」的语义问题。

## 归档状态

- 实现、测试、spec 全部落地并提交。
- **未做**：真机重启 `tauri dev` 验证（代码路径已由端到端探针覆盖：冷热耗时、会话数、断线自愈）。
- **未做**：清理旧二进制泄漏的残留远端会话（需手工 `loginctl terminate-session`；
  新代码不再累积，实测 5 条命令后会话数不变）。
