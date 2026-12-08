# 统一命令执行标准

> 后端任何「起进程」的调用都必须遵守本契约。判据可机械复核（新护栏
> `tools/guards/checks/check_command_execution.py` 钉住）。基础红线：根 `AGENTS.md` 红线 1/2/10、
> `src-tauri/AGENTS.md`「审查红线」。

---

## 1. 职责边界：执行 vs 编排

| | 负责 | 唯一事实源 |
| --- | --- | --- |
| **执行** | 起进程：shell 选择、`cd`、env 送达、PATH、树杀、stdio 采集 | `common/executor`（`ExecTarget` + `create_executor` + `SpawnOptions`） |
| **编排** | 跑什么 / 跑多久 / 怎么收：argv 组合、超时策略、取消赛跑、流式交付、错误分类、子进程登记 | 各业务域（git 的 `common/git/transport` 是其中之一） |

**判据句（可机械复核）**：**换个执行环境就要重写一遍的代码 = 执行细节（必须上收）；只有该领域
才成立的代码 = 编排（留在该域）。**

## 2. 唯一调用契约

调用方**只能**产出两种请求，两者都不含：shell 程序名、`cd`、`VAR=value` 前缀、`'`/`"` 转义。

> **路径是字面量，不是 shell 模板**：argv 形态与 `shell_escape` / `safe_path` / `base64_write_script`
> 都会（单引号或直接传参）**阻止 `$VAR` 展开**。需要 `$HOME` 前缀时，必须先在目标环境解析
> （`core::exec::run(target, "printenv", &["HOME"])` / `theme::common::wsl_home`）再拼绝对路径；
> **禁止**把 `"$HOME/…"` 这类模板传给按字面量处理的入口（单引号会把它写进名为 `$HOME` 的目录）。

| 形态 | 契约 | 适用 |
| --- | --- | --- |
| **argv** | `core::exec::{run,collect,spawn,spawn_with}` 或 `SpawnOptions::new(cmd, args).with_current_dir(..).with_env(..)[.with_kill_tree()]` | 命令与参数可枚举（git、mkdir、find、rm、mv、printenv、test…） |
| **script** | `core::exec::{collect_script,run_script}`（`(target, script, dir, env)`） | 确有管道 / 重定向 / heredoc / 用户给定的命令串 |

`script` 形态的 shell 选择由**执行层**决定，facade 只是转发：

- 统一入口是 `CommandExecutor::spawn_script(ScriptOptions)`（**无默认实现**，缺实现编译不过）；
  facade `core::exec::{collect_script,spawn_script}` 仅是它的薄封装。
- **Local**：Windows `cmd /C`、Unix `sh -c` —— 唯一实现处
  `platform::shell_launch::shell_argv`，由 `LocalExecutor` 消费（与 PTY 任务命令同主题）；
- **WSL / SSH**：脚本**直接作为登录 shell 的执行体**（`bash -lc "export …; cd …; <script>"`），
  前缀由 `common::executor::login_script` 单点渲染；不再嵌套一层 `sh -c`。

`ExecTarget::Local` 的 **argv** 形态由 `LocalExecutor` 直接 `spawn`：`current_dir` 原生支持
Windows verbatim 路径（`\\?\…`），**不做** shell 解析。

## 3. 禁止形态

- **V1**：把 shell 当命令传 —— `cmd` 实参是 `"sh"` / `"bash"` / `"cmd"` / `"powershell"` / `"pwsh"`；
- **V2**：自造 shell 选择 —— 出现 `remote_shell_name` 式的执行环境分叉（shell 选择属于执行层）；
  script 形态内容里的路径转义（`shell_escape` / `safe_path`）不算违规 —— 那是脚本内容，
  不是 shell 选择；
- **V3**：绕过统一接口 —— 生产代码直接 `std::process::Command` / `tokio::process::Command`。

> **判据边界（静态可判定的射程，勿误读为全称）**：V1 只捕获「shell 名字面量**直接**作为
> `cmd` 实参」；`let shell = pick(); run(t, shell, …)` 这类经变量间接传入不在射程内（V2 的
> `remote_shell_name` 只覆盖已知的「自造选择」形态）。间接形态靠评审 + 本规范的「唯一入口」约定约束。

**豁免**（仅此类，且文件内必须注释说明原因）：`platform/host_path/*`（PATH 引导探测）、
`platform/process_spawn/*`（OS 进程原语，位于 executor 之下）、`platform/reveal/*`、
`platform/process_memory/*`（fire-and-forget 平台原语）、`terminal/*`（PTY 通道，非命令执行）、
测试夹具（`#[cfg(test)]`）。详见 `quality-guidelines.md`「平台差异集中化 · 边界」。

## 4. git 传输层的行为冻结

`common/git/transport` 迁移到 argv 形态时**只换「怎么跑」**，git 业务逻辑逐字不变：

- argv 组合：`-c k=v` 配置项在前、用户 args 在后（**不**插入 `--`；`git -- <cmd>` 被 git 拒绝）；
- `git_command_timeout` 策略（Local 有上界、WSL/SSH 长操作无墙钟）；
- `classify_stderr` / `GitExecError`；
- `with_default_env("git")`（`GIT_OPTIONAL_LOCKS=0`）与 `GIT_TERMINAL_PROMPT` 注入。

契约见 `git-domain.md` §9/§13；golden 用例 `transport/tests.rs::git_argv_matches_pre_migration_shape_and_omits_stray_double_dash`。

## 5. 测试要求

- `platform::shell_launch::shell_argv`：三端纯函数断言（Windows `cmd /C`、Unix `sh -c`）。
- `common::executor::login_script`：**WSL/SSH 登录脚本前缀的纯函数直测**（env / cd / exec 与
  script 两种体）—— 远程分支的核心在这里可脱离真实主机验证。
- `core::exec::collect_script` / `run_script` / `spawn_script`：Local 的脚本语义（退出码 / stderr /
  `current_dir` / `env`）跨平台断言；远端 spawn 本身由 `common/executor` 单测与 CI 矩阵兜底。
- `common::utils::command::local::base64_write_script`：脚本拼装 + 路径转义直测（WSL/SSH 写文件复用）。
- 迁移每个域时先写等价性测试，再改「怎么跑」；断言用 `tempdir()` 推导路径（红线 13）。

---

## 6. SSH 连接复用（连接池）2026-12-08

### 1. Scope / Trigger

- Trigger：远程项目「打开一次」跑 12 条 git 命令 = 12 次完整握手（TCP + 密钥交换 + 认证），
  每次都在远端留下一个 sshd 会话。实测 `loginctl` 累积到 64 个会话后逼近
  `MaxSessions 10` / `MaxStartups 10:30:100`，sshd 开始拒绝新连接
  （`kex_exchange_identification: Connection closed by remote host`），
  应用侧表现为 `SSH error: Disconnected`。
- Scope：`common/executor/ssh_pool.rs`（新增）、`common/executor/ssh.rs`、
  `common/executor/ssh_auth.rs`、`common/connection/{types,model}.rs`。

### 2. Signatures

```rust
// 身份：四项**全部**参与（含凭据）
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ConnectionKey { pub host: String, pub port: u16, pub username: String, pub auth: AuthMethod }

pub const IDLE_TIMEOUT: Duration = Duration::from_secs(300);

pub struct ConnectionPool { /* Mutex<HashMap<ConnectionKey, Pooled>> + idle_timeout */ }
impl ConnectionPool {
    pub async fn acquire(&self, key: &ConnectionKey) -> Result<Arc<Handle<Client>>, PoolError>;
    pub fn touch(&self, key: &ConnectionKey);
    pub fn sweep_idle(&self);
    // remove / clear / len / is_empty：测试与故障排查
}
pub fn shared() -> &'static ConnectionPool;   // 进程级单例

pub enum PoolError { MissingCredentials(String), Connect(#[from] anyhow::Error) }
```

### 3. Contracts

1. **池化的对象是连接，不是命令。** 一条连接可并发开多个 channel；每条命令仍是独立
   channel（自己的 stdin/stdout/stderr / 退出码 / `kill_tree` / cancel）。省掉的只有握手。
2. **`auth` 必须参与身份。** 这是唯一无法从「连接可用」反推的维度 —— 连接活着 ≠ 凭据仍是
   用户以为的那份。漏掉它，改密码后会连上一次会话且无任何报错可循。
3. **失效判据只有一个**：`Handle::is_closed()`，在取用点判断并重建一次。
   重连只试一次：连续失败是认证 / 网络问题，不是池的问题，必须把真实错误抛出。
4. **命令结束不得 disconnect。** 连接是共享资源，断开它会连带杀掉同主机其它命令的 channel。
   回收责任在 `sweep_idle`（空闲超时）。
   **这条是语义反转**：一次一连接的旧模型里，「命令结束必须 disconnect」是防泄漏的必需品；
   池化后保留它就会把共享连接掐断。两处改动必须同进同退。
5. **回收挂在取用路径上**（`acquire` 顺带 `sweep_idle`），不引入后台任务 / 定时器。
   池的唯一使用模式就是取用，取用时回收与「空闲超时」语义天然对齐；测试用
   `Duration::ZERO` 即可验证判据，不必等定时器。
6. **锁临界区不得含 await**：握手（可能数秒）与命令执行都在锁外；锁内只有查表 / 插入 / 摘除。
7. **锁中毒容忍继续 + warn**（对齐 `common/terminal/locks.rs::lock_warn`）。fail-loud 会把一次
   偶发 panic 放大成「SSH 完全不可用」；静默降级成「每次新建连接」又会掩盖症状。
8. **PTY 终端会话不池化**（`terminal/remote.rs`）：它本来就是「一条用户会话一条连接」，
   生命周期由用户开关决定；池化会引入「用户关了终端但连接还热着」的语义问题。

### 4. Validation & Error Matrix

| 场景 | 期望 | 风险 |
|---|---|---|
| 同身份第二条命令 | 复用，不握手（热路径 ~9ms vs 冷 ~325ms） | — |
| 换凭据 | 视为另一条连接 | 复用旧连接 = 「改密码后仍用旧会话」的静默错误 |
| 同 host 不同 port / user | 各自独立连接 | 串用会连到错误账号 |
| 连接已 `is_closed` | 摘除 + 重建一次 | 不重建 = 永久 `Disconnected` |
| 建连失败（网络 / 认证） | 原样上抛 `PoolError::Connect` | 吞成 `Killed` 会让用户无从判断 |
| `AuthMethod::Unset` | `PoolError::MissingCredentials`，**不发起任何网络连接** | 空密码登录 = 服务器侧留失败记录 |
| 空闲超阈值 | 回收（`now - last_used >= idle_timeout`） | 不回收 = 远端会话常驻 |
| 恰好等于阈值 | 视为超时（严格 `<`） | `<=` 会让边界行为不可预测 |
| 同主机 >10 并发 channel | sshd `MaxSessions 10` 会拒绝 | **已知未做**：当前 git 负载串行，未触及上限 |

### 5. Good / Base / Bad Cases

- Good：打开远程项目 → 12 条 git 命令共用一条连接 → 新增 1 个远端会话。
- Base：切走 5 分钟后回来 → 连接已回收 → 重新握手一次（可接受）。
- Bad：把 `wait_from_watch` 里的 `touch` 改回 `disconnect` —— 第一条命令结束就掐断共享连接，
  同主机其它在途命令全部 `Disconnected`。

### 6. Tests Required

- `common::executor::ssh_pool::tests`（**不建真实连接**）：
  `credentials_are_part_of_the_identity` / `host_port_and_user_all_matter` /
  `freshness_is_strictly_less_than_the_timeout`（含「恰好等于阈值」边界）/
  `a_fresh_pool_is_empty`（`len` / `is_empty` / `clear` / `remove` 幂等）。
- 回收判据必须是**纯函数** `is_fresh(last_used, now, idle_timeout)`：`Pooled` 持有 `Handle`，
  `russh` 没有公开的无连接构造器，直接断言条目会逼测试去建真实连接。
- 端到端（手工探针，不入 CI）：冷热路径耗时、打开项目新增会话数、远端杀连接后自愈。

### 7. Wrong vs Correct

#### Wrong
```rust
// 每条命令一次完整握手：12 条 git 命令 = 12 次 TCP + 认证 + 12 个远端会话
let handle = ssh_auth::connect_and_authenticate(host, port, user, auth).await?;
let mut channel = handle.channel_open_session().await?;

// 或者：池化之后仍保留「命令结束 disconnect」
if let Some(code) = code {
    handle.disconnect(Disconnect::ByApplication, "", "").await;  // 掐断共享连接
}
```

#### Correct
```rust
let key = ConnectionKey::new(&self.host, self.port, &self.username, &self.auth);
let handle = pool::shared().acquire(&key).await.map_err(|e| ExecError::Ssh(e.to_string()))?;
let mut channel = handle.channel_open_session().await?;
// …
if let Some(code) = code {
    pool::shared().touch(&key);   // 只刷新空闲计时，不断开
    return Ok(i32::try_from(code).unwrap_or(i32::MAX));
}
```
