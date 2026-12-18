# 设计：会话身份 env 的边界授权与默认清洗

## 1. 第一性原理推导

### 1.1 我们在传递什么

hook 上报（`/hook/{source}`）需要一个事实：「这条上报属于哪条 live session」。当前协议让子进程从环境变量
`NEEKO_SESSION_ID` 读取该值并作为 `hints.neeko_session_id` 回传；后端把它当作**精确归因**的凭据
（`live_sessions/wiring/hooks.rs` 的 `attributed_session`）。

本质上，这是一个**能力（capability）**：持有该字符串的进程可以改写对应会话的标题与状态。

### 1.2 环境变量的本质缺陷

进程环境的语义是「**沿进程树无条件继承，直到某个边界显式覆盖或移除**」：

- 它不表达「作用域」—— 只要父进程有，所有后代都有；
- 没有「边界失效」—— 一个会 spawn 任意子进程的宿主（Neeko 应用本身、dev server、shell 里再启动的
  另一个 Neeko）会把上一层的身份当成自己的身份继续向下传；
- 因此「我是哪个会话」不是环境变量的合适语义，除非**每个跨进程边界都重新裁决一次**。

### 1.3 由此得到的不变量

> **I1 默认无菌**：任何新进程的基线环境里都不含 Neeko 会话身份。身份不是“继承来的”，而是 spawn 边界
> “授予的”。

> **I2 边界授权**：只有**专属某一会话的进程子树根**（PTY 会话、每会话独占的 chat agent 进程）才在创建
> 该子进程的那一刻写入该会话的身份；多会话共享进程（`opencode serve`）与非会话进程（git / LSP / DAP /
> 脚本）一律不带身份。

> **I3 权威优先**：边界写入的内部身份高于用户配置 env 与调用方 `extra_env`，同名键以边界身份为准。
> 否则用户 `chat_env` 里的 `NEEKO_SESSION_ID` 或调用方误传都能劫持归因。

> **I4 键单一来源**：身份键名是跨 Rust / TS 模板的契约，必须只有一份常量定义；写入侧、清洗侧、
> 上报侧（模板锚点测试）全部引用它。没有生产者的键不允许被半吊子地“保留”（见 §6 范围决策）。

推论：Neeko 应用作为**多会话宿主**，自身环境里的 `NEEKO_SESSION_ID` 不是它的身份，而是“启动它的那个
终端的身份”。这个事实在应用进程内没有任何合法用途，必须在它向任何子进程传递之前被剥掉。

### 1.4 为什么是「spawn 边界清洗」而不是别的

| 备选 | 为什么不选 |
| --- | --- |
| 应用启动时 `std::env::remove_var` 清理自身 env | 进程级全局变更与多线程不同步（仓库 `env_defaults.rs` 已明文否决进程级 env 写入）；只保护「当前启动」这一条路径，未来新增 spawn 点仍会泄漏；测试也无法隔离。 |
| 只在 chat adapter 覆写 `NEEKO_SESSION_ID` | 能止血本事故，但 `NEEKO_PROJECT_ID`/`NEEKO_TEAM_*`/任意新 spawn 路径仍继承脏身份；违反 I1。 |
| hook 服务端按 cwd / 标题做启发式校验 | 掩盖 spawn 缺陷；`wiring::hooks` 明确「不按 cwd 猜」；shell 内 `cd` 后 cwd 本就可合法漂移，会误杀真实会话。 |
| 关闭 chat 进程里的 pi hook 上报 | 只处理 pi 一条通道，且破坏 hook 作为状态/标题/通知来源的既有设计；不是身份泄漏的根因。 |
| 每次 spawn 复制一份干净环境 `env_clear()` 再补 PATH/TEMP 等 | 白名单容易漏（用户 shell / 代理 / locale / HOME 等）；会改变现有命令行为。清洗「已知身份键小黑名单」最小且低风险。 |

## 2. 架构与落点

### 2.1 单一键表（低层模块）

新增 `src-tauri/src/common/identity_env.rs`（`common/mod.rs` 挂 `pub mod identity_env;`）：

```rust
pub const NEEKO_SESSION_ID: &str = "NEEKO_SESSION_ID";
pub const NEEKO_PROJECT_ID: &str = "NEEKO_PROJECT_ID";
pub const NEEKO_TEAM_ID: &str = "NEEKO_TEAM_ID";
pub const NEEKO_TEAM_MEMBER_ID: &str = "NEEKO_TEAM_MEMBER_ID";
pub const NEEKO_TEAM_SHARE_DIR: &str = "NEEKO_TEAM_SHARE_DIR";
pub const NEEKO_TEAM_TOKEN: &str = "NEEKO_TEAM_TOKEN";

/// 任何 spawn 都必须先从继承环境里剥掉的本应用身份键。
pub const AMBIENT_KEYS: &[&str] = &[
    NEEKO_SESSION_ID, NEEKO_PROJECT_ID, NEEKO_TEAM_ID, NEEKO_TEAM_MEMBER_ID,
    NEEKO_TEAM_SHARE_DIR, NEEKO_TEAM_TOKEN,
];
```

现有常量位置改为 re-export，保持调用路径稳定、不产生第二份字面量：

- `live_sessions::env::SESSION_ID_ENV` → `pub use crate::common::identity_env::NEEKO_SESSION_ID as SESSION_ID_ENV;`
  （`live_sessions` 对外仍导出 `SESSION_ID_ENV`；模板测试继续断言同一常量）。
- `agent::team::identity::env::{TEAM_ID_ENV, TEAM_MEMBER_ID_ENV, TEAM_SHARE_DIR_ENV, TEAM_TOKEN_ENV}`
  → re-export 对应常量（保留模块文档与 `member_env` 不变）。

依赖方向：`common::identity_env` 是最低层（无 domain 依赖），`common::executor`、`terminal`、
`agent` 都可依赖它，不形成环。

### 2.2 默认清洗：执行出口

**统一执行层**（所有 `core::exec` / `common::executor` 路径）：

- `LocalExecutor::spawn_with` 与 `spawn_detached` 构造 `tokio::process::Command` 时：先对每个
  `AMBIENT_KEYS` 调 `command.env_remove(key)`，再 `envs(opts.env)` 应用显式 env。
  顺序语义：**继承环境剥除 → 显式传入的 env 生效**（显式值可以是身份键，如 chat adapter 传入，
  也可以是普通变量）。
- WSL executor（`common/executor/wsl.rs` 构造 `wsl.exe` 的 `Command`）同样先剥除身份键；
  WSL 远端 env 由命令行显式构造，不受影响。
- SSH executor 走协议通道，不继承 host env 到远端；host 侧若有本地拉起 `ssh` 进程的路径，同样遵循。

**PTY 创建**（`terminal/manager.rs`，不走 executor）：

- local：`CommandBuilder` 构造完程序/参数、设置 `TERM`/`COLORTERM` 之前，先对 `AMBIENT_KEYS`
  逐个 `cmd.env_remove(key)`；随后写入 `NEEKO_SESSION_ID = id`；最后应用 `extra_env`。
  团队成员的 `NEEKO_TEAM_*` 由 `extra_env` 显式写入，因此不会被清洗吃掉；普通终端不会继承启动
  终端的旧团队身份。
- WSL：`wsl.exe` 的宿主 `Command`（`CommandBuilder::new("wsl.exe")`）同样先剥除；Linux 侧继续在
  shell 前缀里 `export NEEKO_SESSION_ID=...`。
- SSH：`remote_shell_prefix` 已用 `export NEEKO_SESSION_ID=...` 在远端建立身份；无需额外清洗
  （远端 shell 环境由登录 shell 初始化）。

> 注意身份优先级：已有代码在 `extra_env` 之后没有别的覆盖；为落实 I3，`NEEKO_SESSION_ID` 应放在
> `extra_env` 之后写入（当前 `manager.rs` 是 SESSION_ID 在前、extra_env 在后；本任务把顺序调整为
> 清洗 → `extra_env` → 内置会话身份），并同步更新 `create_session` 的文档注释与相应测试。

### 2.3 会话边界授权：chat adapter

在 `agent/chat/adapter.rs` 提供唯一合成函数（纯函数、可测）：

```rust
/// 每会话独占进程的 spawn env：用户配置在前，内部会话身份最后（后者权威）。
pub fn chat_process_env<'a>(
    ctx: &'a AgentContext,
    base: &'a BTreeMap<String, String>,
) -> Vec<(&'a str, &'a str)> {
    let mut env: Vec<(&str, &str)> = base.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    env.push((NEEKO_SESSION_ID, ctx.session_id.as_str()));
    env
}
```

应用点（各 adapter 的 `create` spawn 路径）：

- `PiRpcAdapter::spawn_in` 增加显式 identity 参数（或拆出 `spawn_session(ctx, ...)`）：
  - 会话路径 `spawn_process(ctx, tail)` 传 `chat_process_env(ctx, &self.env)`；
  - 会话外命令查询（`list commands` / `models`）不传身份，仍走默认清洗（`spawn_in` 无 identity）。
  - 恢复路径（`resume` 带 `--session`）同样走会话路径，自然带上身份。
- `AcpAdapter::create` 的 `AcpIo::Spawn` 分支：用 `chat_process_env(ctx, &self.env)`。
- `DeepSeekHarnessAdapter::create`：同上。
- `ServeAdapter`（`opencode serve` 共享单例）：**不调用** `chat_process_env`；注释写明原因
  （进程服务全部会话，单会话 id 是错误事实；默认清洗已保证无脏身份）。

### 2.4 身份键清单测试

- `common::identity_env` 单测：常量值与 `AMBIENT_KEYS` 成员关系；确保 `NEEKO_SESSION_ID` 是其中一项、
  `live_sessions::SESSION_ID_ENV` / `agent::team::identity::env::TEAM_*` 与之一致（同址同值）。
- 模板键一致性测试既有断言（`embedded_templates_read_the_session_id_env_key`）继续通过；可扩展到
  `EnvHints` 字段：`AMBIENT_KEYS` 覆盖所有可被模板回传的会话/团队身份键（`NEEKO_PROJECT_ID` 等）。

## 3. 契约 / 接口汇总

| 边界 | 默认继承环境 | 显式写入 | 结果 |
| --- | --- | --- | --- |
| git / LSP / DAP / 普通 exec 子进程 | 剥除 `AMBIENT_KEYS` | 调用方 env | 无身份（若调用方显式传，按显式值） |
| chat 会话进程（pi-rpc / acp / deepseek） | 剥除 `AMBIENT_KEYS` | 用户 chat_env → `NEEKO_SESSION_ID=ctx.session_id` | 正确归属到 chat 会话 |
| `opencode serve` 共享进程 | 剥除 `AMBIENT_KEYS` | 用户 chat_env + 内部密码 | 无会话身份 |
| local PTY 会话 | 剥除 `AMBIENT_KEYS` | 调用方 extra_env（团队等）→ `NEEKO_SESSION_ID=id` | 正确归属到该终端 |
| WSL PTY 会话 | host 侧剥除 `AMBIENT_KEYS` | Linux 侧 shell `export NEEKO_SESSION_ID=id` + extra_env？ | 正确归属；不继承宿主身份 |
| SSH PTY 会话 | 远端独立环境 | `export NEEKO_SESSION_ID=id` | 正确归属 |

> WSL/SSH 的 `extra_env` 现状：本地 `create_session` 文档明确 WSL/SSH 忽略 `extra_env`（跨传输注入是另一
> 功能）；本任务不改这一点，只保证身份不被错误继承。

## 4. 验证矩阵

| 场景 | 预期 |
| --- | --- |
| 父进程 env 有 `NEEKO_SESSION_ID=old`，exec spawn 无显式 env | 子进程 `NEEKO_SESSION_ID` 不存在（或为空） |
| 父进程 env 有 `NEEKO_SESSION_ID=old`，exec spawn 显式传 `NEEKO_SESSION_ID=new` | 子进程看到 `new` |
| 父进程 env 有 `NEEKO_TEAM_ID=tm_1`，普通终端 PTY 创建 | 子进程看不到 `NEEKO_TEAM_ID` |
| 团队成员终端 PTY 创建（extra_env 带 team 键） | 子进程看到 `NEEKO_TEAM_*`；`NEEKO_SESSION_ID` 为自身 id |
| chat agent spawn（pi/acp/deepseek），用户 chat env 误带 `NEEKO_SESSION_ID=spoof` | 子进程看到 `ctx.session_id`（内部身份优先） |
| `opencode serve` spawn | 子进程无 `NEEKO_SESSION_ID` |
| 从带 `NEEKO_SESSION_ID` 的 Neeko 终端启动应用，在另一项目发起 agent-chat | 后端 hook 归因日志不再出现启动终端 id；启动终端行不变化 |
| 旧数据行已污染 | 不自动改标题/状态（用户可删），不影响新会话正确性 |

## 5. 风险与回滚

- **失败模式**：若某 adapter 忘记接入 `chat_process_env`，该 adapter 的 chat 进程仍不带身份（hook 归因
  为空被丢弃，不会错写到别的会话）—— 退化为「缺少 hook 增强」而非污染。可接受。
- **PTY 顺序调整风险**：身份优先级从「extra_env 可覆盖」改为「内部身份最后写」。当前唯一 extra_env
  生产者是团队 env（不含 SESSION_ID），测试同步断言顺序即可。
- **回滚**：单 commit 回滚（常量模块 + 清洗 + adapter 合成）；不改数据库 schema / 不删数据。

## 6. 范围决策：`NEEKO_PROJECT_ID`

模板 5 处读 `NEEKO_PROJECT_ID`（通知归因的辅助提示），但当前 Rust 侧没有任何注入点。第一性原则要求
「没有生产者的协议字段不应存在」，但补齐它涉及 PTY 三端（local/WSL/SSH prefix）与 chat 全 adapter，
扩大本 bugfix 的回归面。决策：

- 本任务把 `NEEKO_PROJECT_ID` 纳入 `AMBIENT_KEYS`（防止未来被内嵌 shell 继承），不新增注入；
- 另行记录后续任务：要么在 PTY/chat 边界同步注入 project id，要么从模板删除该读取（避免长期死字段）。
