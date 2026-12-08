# Design — SSH 连接池

## 1. 第一性原理

**池化的是什么？** 不是命令，是**连接**。

- 一条 SSH 连接（`russh::client::Handle`）可以并发开多个 channel；
- 每条 channel 是一次独立执行：自己的 stdin/stdout/stderr、自己的退出码、自己的 `kill`；
- 因此「复用连接」与「命令隔离」不冲突 —— 省掉的只有握手。

**代价是什么？**

| 代价 | 处置 |
|---|---|
| 共享连接被断 ⇒ 所有命令一起失败 | 取用点 `is_closed()` 判据 + 重建（R2） |
| 远端会话常驻 | 空闲回收（R3） |
| 命令结束不能断开连接 | 语义反转，回收责任转移（R4） |
| 凭据变更后仍命中旧连接 | `auth` 参与身份（R1） |

**身份为什么必须含 `auth`**：这是唯一无法从「连接可用」反推的维度。连接活着 ≠ 凭据仍是用户
以为的那份。漏掉它，改密码后用户会连上一次会话，没有任何报错可循。

## 2. 结构

```
common/executor/
├── ssh.rs           SshExecutor：spawn_login_script → pool.acquire(key) → channel_open_session
├── ssh_auth.rs      connect_and_authenticate（唯一建连点）+ PoolError
├── ssh_pool.rs      ConnectionKey / ConnectionPool / shared()
└── mod.rs           pub use ssh_pool::{ConnectionKey, ConnectionPool}
```

依赖方向：`ssh.rs → ssh_pool → ssh_auth`。`ssh_auth` 不认识池（它只负责「建一条连接」），
池不认识命令（它只负责「给一条可用连接」）—— 两个方向都不反向。

## 3. 契约

### 3.1 `ConnectionKey`

```rust
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ConnectionKey {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,   // 参与身份
}
impl ConnectionKey { pub fn new(host: &str, port: u16, username: &str, auth: &AuthMethod) -> Self }
```

`AuthMethod` 因此需要 `Hash`（两个重复定义 `connection/types.rs` 与 `connection/model.rs` 都加）。

### 3.2 `ConnectionPool`

```rust
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(300);

pub struct ConnectionPool { entries: Mutex<HashMap<ConnectionKey, Pooled>>, idle_timeout: Duration }

impl ConnectionPool {
    pub fn with_idle_timeout(idle_timeout: Duration) -> Self;
    pub async fn acquire(&self, key: &ConnectionKey) -> Result<Arc<Handle<Client>>, PoolError>;
    pub fn touch(&self, key: &ConnectionKey);      // 刷新空闲计时
    pub fn remove(&self, key: &ConnectionKey);
    pub fn clear(&self);
    pub fn len(&self) -> usize;
    pub fn is_empty(&self) -> bool;
    pub fn sweep_idle(&self);
}
pub fn shared() -> &'static ConnectionPool;        // 进程级单例（LazyLock）
```

### 3.3 `acquire` 的三步

```
① sweep_idle()                          —— 回收挂在取用路径上，无后台任务
② live_entry(key)                       —— 命中且 !is_closed ⇒ 复用（顺带刷新 last_used）
③ connect_and_authenticate(key) → 落池   —— 锁外握手（可能数秒），再取锁插入
```

**锁纪律**：`Mutex` 只在 ①②③ 的查表 / 插入 / 摘除上短暂持有，**不含 await**。
并发建连时后到者覆盖先到者：两条都可用，留一条即可（被覆盖的 `Arc` 计数归零后由 Drop 关闭）。

### 3.4 `PoolError`

```rust
pub enum PoolError {
    MissingCredentials(String),   // AuthMethod::Unset：未发起任何网络连接
    Connect(#[from] anyhow::Error),
}
```

区分「缺凭据」与「建连失败」，让调用方能给出可行动的报错，而不是统一压成一句 `SSH error`。

### 3.5 `SshExecutor::spawn_login_script` 的改动

```rust
// 旧
let handle = Arc::new(Mutex::new(connect_and_authenticate(...).await?));
let mut channel = { handle.lock().await.channel_open_session().await? };

// 新
let key = ConnectionKey::new(&self.host, self.port, &self.username, &self.auth);
let handle = pool::shared().acquire(&key).await.map_err(|e| ExecError::Ssh(e.to_string()))?;
let mut channel = handle.channel_open_session().await.map_err(...)?;
```

`Handle` 不再需要 `Mutex` 包裹（`russh` 的 `Handle` 自身是 `&self` 方法），
`kill_for` 的签名随之从 `Arc<Mutex<Handle>>` 简化为 `Arc<Handle>`。

### 3.6 `wait_from_watch` 的语义反转（关键）

| | 旧（一次一连接） | 新（共享连接） |
|---|---|---|
| 命令结束 | **必须** `disconnect` | **不得** `disconnect` |
| 否则 | 每条命令泄漏一个远端 sshd 会话 | 连带杀掉同主机其它命令的 channel |
| 回收责任 | 命令结束时 | `sweep_idle`（空闲超时） |

```rust
// 新：只刷新空闲计时
if let Some(code) = code {
    pool::shared().touch(&key);
    return Ok(i32::try_from(code).unwrap_or(i32::MAX));
}
```

## 4. 取舍：为什么不用其它方案

| 方案 | 效果 | 为什么不选 |
|---|---|---|
| **A 连接池**（本方案） | 12 次握手 → 1 次 | — |
| B 合并 git 命令 | 握手降 4-6 倍 | 只治 git 域；解析逻辑变复杂；与池化正交（可以后续叠加） |
| C OpenSSH `ControlMaster` | 零代码改动 | 要放弃 russh 自建连接模型；三平台各验一遍；与红线 1「统一执行接口」的既有实现分叉 |
| D 只加「命令结束 disconnect」 | 不泄漏但仍是 12 次握手 | 这是**上一个提交**做的事，只治泄漏不治成本 |

**A 与 B 不冲突**：池化后再合并命令，收益会进一步放大，但那是独立优化。

## 5. 为什么回收不做定时任务

三种做法：

1. 后台 tokio 任务每 N 秒 sweep —— 需要一个随应用生命周期启停的 runtime handle，
   测试要等定时器或注入时钟；
2. `Drop` 时关闭 —— 但连接在池里，`Drop` 不会发生；
3. **挂在取用路径上**（本方案）—— `acquire` 顺带 sweep。

选 3 的理由：池的唯一使用模式就是「取用」，取用时回收与「空闲超时」的语义天然对齐；
没有后台线程要管，测试用 `Duration::ZERO` 就能直接验证判据。

## 6. 测试策略

**单测（不建真实连接）**
- 身份判据：`credentials_are_part_of_the_identity` / `host_port_and_user_all_matter`
- 回收判据抽成纯函数 `is_fresh(last_used, now, idle_timeout)`，测试边界
  （`freshness_is_strictly_less_than_the_timeout`：恰好等于阈值即超时）
- 空池观测面（`a_fresh_pool_is_empty`：`len` / `is_empty` / `clear` / `remove` 幂等）

**为什么回收判据要抽成纯函数**：`Pooled` 持有 `Handle`，`russh` 没有公开的无连接构造器。
直接对条目断言会逼测试去建真实连接 —— 那就不是单测了。

**端到端（手工探针，验完即删）**
- 冷热路径耗时对比（AC1）
- 打开项目新增会话数（AC2）
- 远端杀掉自身 sshd-session 后自愈（AC6）

## 7. 风险与已知边界

| 风险 | 说明 | 处置 |
|---|---|---|
| 单连接承载全部并发 | sshd `MaxSessions 10` 限制**单连接**的并发 channel 数 | 当前 git 负载是**串行**的（`Promise.all` 里各命令不同连接但同一项目内顺序执行）；若将来出现 >10 并发同主机命令，需要多连接池化（每身份 N 条）。**已知未做** |
| 连接长期存活 | 网络中间设备可能静默断开 | `is_closed()` 在取用点判断；实测断线后自愈 |
| `auth` 含敏感数据作为 HashMap key | key 在内存里，不出进程 | 可接受；若将来要打日志必须脱敏 |
| 两份 `AuthMethod` 定义 | `connection/{types,model}.rs` 逐字重复 | 本任务两份都加 `Hash`；合并是独立清理 |
