# SSH 连接池：复用 TCP/认证，把每条命令一次握手降到每主机一次

## Goal

让「一台远程主机」在进程生命周期内只保留**一条已认证连接**，命令在它上面开 channel 并发执行。
消除「每条命令一次完整握手」这一结构性浪费，以及它带来的远端 sshd 会话泄漏。

## 背景与实测（2026-12-08）

### 旧模型：一条命令 = 一次完整握手

`SshExecutor::spawn_login_script` 每次调用都执行：

```rust
let handle = ssh_auth::connect_and_authenticate(&self.host, self.port, &self.username, &self.auth).await?;
```

即 **TCP 建连 + 密钥交换 + 认证**。命令执行完连接即丢（早期版本连 `SSH_MSG_DISCONNECT`
都不发，russh 的 `Drop for Handle` 只打日志）。

### 放大倍数

一次「打开远程项目」触发的 git 负载：

| 操作 | SSH 命令数 | 来源 |
|---|---|---|
| `get_git_info` | 6 | `is_git_repo` / `rev-parse` / `branch` / `branch -r` / `worktree list` / `remote get-url` |
| `status_porcelain` | 4 | `is_git_repo` / `status` / `rev-parse` / `worktree list` |
| `get_ahead_behind` | 2 | `is_git_repo` / `rev-list` |
| **合计** | **12** | |

⇒ 12 次握手、12 个远端 sshd 会话。

### 症状

- 远端 `loginctl list-sessions` 实测累积到 **64** 个会话；
- 逼近 `MaxSessions 10` / `MaxStartups 10:30:100` 后 sshd 拒绝新连接：
  `kex_exchange_identification: Connection closed by remote host`；
- 应用侧表现为 `Unknown error: git command failed to spawn: SSH error: Disconnected`。

### 修复前后（同一台 Lima VM，`127.0.0.1:2222`）

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 单条命令（冷，首次握手） | ~325ms | ~325ms |
| 单条命令（热） | ~325ms | **8.9ms** |
| 打开项目（12 条命令） | ~4s | **220ms** |
| 打开项目新增 sshd 会话 | 12 | **1** |
| 10 条连续命令 | ~3.3s | **88ms** |

## Requirements

### R1 连接复用

- 同一 `(host, port, username, auth)` 在池中**至多一条**连接；后续命令复用它开新 channel。
- `auth` **必须**参与身份：换凭据就是另一条连接（否则「改了密码却连上旧会话」是静默错误）。

### R2 失效自愈

- 取用连接时若 `Handle::is_closed()`，丢弃并**重新建立一次**。
- 重连只试一次：连续失败说明是认证 / 网络问题，不是池的问题，必须把真实错误抛出。

### R3 空闲回收

- 连接空闲超过阈值后关闭，避免远端会话常驻。
- 回收挂在**取用路径**上（`acquire` 顺带 sweep），不引入后台任务 / 定时器。

### R4 命令结束不得断连接

- 连接是共享资源：命令结束断开它会连带杀掉同主机其它命令的 channel。
- 回收责任转移到 R3。

### R5 语义不变

- 每条命令仍是独立 channel：stdin/stdout/stderr、退出码、`kill_tree`、cancel 语义逐字不变。
- 终端的 SSH PTY（`terminal/remote.rs`）**不在本任务范围**：它本来就是「一条会话一条连接」，
  生命周期由用户开关决定，不需要池化。

### R6 可观测

- 池暴露 `len` / `is_empty` / `clear` / `remove` / `sweep_idle`，供测试与故障排查使用。

## Acceptance Criteria

- [x] AC1 同身份的第二条命令不再握手（实测热路径 8.9ms vs 冷路径 325ms）。
- [x] AC2 打开项目的 12 条 git 命令只新增 1 个远端会话（实测 `sessions 3 -> 4`）。
- [x] AC3 换凭据产生另一条连接（单测 `credentials_are_part_of_the_identity`）。
- [x] AC4 `host` / `port` / `username` 任一不同都是不同连接（单测 `host_port_and_user_all_matter`）。
- [x] AC5 空闲超阈值被回收；恰好等于阈值即视为超时（单测 `freshness_is_strictly_less_than_the_timeout`）。
- [x] AC6 连接被对端断开后，下一条命令自动重建并成功（端到端实测：远端杀掉自身 sshd-session 后 `echo` 仍成功）。
- [x] AC7 命令结束后**不**断连接（`wait_from_watch` 改为 `touch`，不再 `disconnect`）。
- [x] AC8 `cargo test` 3671 + 125 passed；`cargo clippy --all-targets -D warnings` 干净。
- [x] AC9 45/45 仓库护栏通过。

## Constraints

- 复用面只在**命令执行**（`common/executor/ssh.rs`）；不改 `terminal/remote.rs` 的 PTY 会话模型。
- 不引入后台任务 / 定时器：回收必须挂在取用路径上（YAGNI，且测试不必等定时器）。
- 锁临界区**不得含 await**（握手与命令执行都在锁外）。
- 锁中毒按仓库既有语义**容忍继续**并记 warn（`common/terminal/locks.rs::lock_warn` 同族），
  不 fail-loud、不静默降级。
- 不引入新依赖（复用现有 `russh`）。

## Non-Goals

- 不做连接数上限 / LRU 淘汰（当前场景主机数远小于任何有意义的阈值）。
- 不做「跨进程共享连接」（如 OpenSSH ControlMaster）——那要放弃 russh 自建连接模型。
- 不合并 git 命令（把 12 条压成 2-3 条 shell 脚本是**另一个**优化方向，与池化正交）。
- 不做连接健康探测心跳（`is_closed` 在取用点判断已足够）。

## Notes

- 关联红线：1（统一命令执行接口 —— 池化发生在执行器内部，对外接口不变）、3（阻塞 I/O 隔离）。
- 前置修复（同任务链路上的独立提交）：`fix(ssh): wait for exit-status before closing a channel`
  修掉了 `test -e` 这类无输出命令被误判 `Killed`；本任务把那条「命令结束必须 disconnect」的
  补丁反转为「命令结束不得 disconnect」，因为连接已共享。
- 残留的 28~64 个远端会话是**旧二进制**泄漏的，新代码不再累积；需要手工 `loginctl terminate-session` 清理。
