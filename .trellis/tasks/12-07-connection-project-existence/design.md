# Design — 单一存在性：连接降级为环境派生视图

## 1. 第一性原理

系统里没有「远程项目」这个第二物种。任何项目都是 `(id, path, environment)`：

- `environment` 只回答一个问题：**命令在哪跑**；
- SSH 只是它的一个 variant，额外信息只有**怎么建连**（host/port/user/auth）。

由此推出四条不变量，后续所有代码必须满足：

| # | 不变量 | 现状违反点 |
|---|---|---|
| **I1** | 存在性唯一：`project_manager` 是唯一真相，前端 store 是只读投影 | 无创建非 Local 项目的入口（`project/manager.rs:71`） |
| **I2** | 环境自足：`environment` 内含建连全部信息 | 凭据三份：`env.auth` / `entry.saved_auth` / `remoteAuthStore` |
| **I3** | 渲染单输入：分组是 `projects` 的纯函数，键 = 环境身份 | `groupProjects` 以 entries 为门槛并丢弃未命中的项目（`groupProjects.ts:31-35`） |
| **I4** | 创建即存在：添加在同一事务内完成 存在性 + 持久化 | `handleEntryAdd` 只写内存 entries |

## 2. 数据流：现状 vs 目标

```
现状（四份表示，任一处断链即症状）
  Dialog ──▶ connectionStore.remoteEntries ──┐
                                             ├─▶ groupProjects ──▶ 侧栏
  project_manager ──▶ projectStore.projects ─┘        ▲
        ▲                                             │
        └── add_project（仅 Local）          entry.saved_auth / remoteAuthStore（凭据副本）

目标（一条链，三处投影）
  Dialog ──▶ add_connection_project(env) ──▶ project_manager（唯一真相）
                                                   │
                        ┌──────────────────────────┼───────────────────────┐
                        ▼                          ▼                       ▼
             projectStore.projects        groupProjects(projects)     save_session
             （前端只读投影）              （按 env 分组）             （往返一致）
```

## 3. 契约

### 3.1 后端：单一创建入口

`ProjectManager` 增加一个**通用**创建方法（`add_project` 收窄为它的本地便捷包装，避免两个字段装配点）：

```rust
// 概念签名，非最终代码
pub fn add_project_with_env(
    &mut self,
    name: String,
    path: PathBuf,
    environment: ProjectEnvironment,
    agent_id: Option<String>,
    ide: Option<String>,
    avatar_color: Option<String>,
) -> Result<Project>
```

语义约束：

- `environment == Local` ⇒ 保留现有行为：`path.exists()` 校验 + 本地 git 探测。
- 其他环境 ⇒ **跳过**本地路径校验与本地 git 探测（远端路径在本机必然不存在），`git_info = None`，
  由激活后的 watcher/命令填充（与 `add_project_from_session` 的既有语义对齐，`manager.rs:110-116`）。
- 成功即 `notify_persist()`，与 `add_project` 一致。

命令层（红线 6：只做参数校验 + 调度）：

```rust
#[tauri::command]
pub fn add_connection_project(
    name: String, path: String,
    environment: ProjectEnvironment,
    agent_id: Option<String>, ide: Option<String>, avatar_color: Option<String>,
    state: State<AppStateWrapper>,
) -> Result<Project, AppError>
```

注册进 `lib.rs` 的 `neeko_invoke_handler!`（命令注册单一事实源）。

**安全**：`environment` 来自前端，必须校验 `Remote { port != 0, host/username 非空 }`；`path` 按红线 8
做形态校验（绝对路径、拒绝 `..` 穿越），但**不做** `canonicalize`（远端路径本机不存在，canonicalize 必失败）。

### 3.2 前端：创建链

`useConnectionProjects.handleEntryAdd` 拆成两步，且第二步必须成功才算「添加完成」：

1. 经 `add_connection_project` 建立项目 → `projectStore` 追加（与 `addProjectFromPath` 同形）；
2. `saveSession()`（此时后端已持有该项目，才会真正落盘）。

失败处理：项目创建失败 ⇒ 不写入任何 entry/UI 状态，向用户报错（禁止「UI 成功、后端没有」的半态）。

### 3.3 前端：渲染链

`groupProjects(projects)` 去掉 `remoteEntries` 参数：

- `Remote` 分组键 = `${host}:${port}:${username}`（环境身份，替代裸 `host` 别名匹配）；
- `Wsl` 分组键 = `distro`；
- 分组的「添加 / 删除」动作参数从 `entry.id` 改为**分组键**（环境身份），不再依赖 entry 实体。

### 3.4 凭据：一份表示（D3 决策点）

- **方案 i（推荐）** `AuthMethod` 增加 `Unset` variant：「尚未提供凭据」是环境的合法状态。
  - `ssh_auth::authenticate` 对 `Unset` 返回明确错误（`InvalidInput("credentials required")`）；
  - 序列化时按「记住凭据」开关决定写真实凭据还是 `Unset`；
  - `needsRemoteAuth` 判据变为 `env.auth is Unset` —— 单一输入，无新鲜度问题；
  - `remoteAuthStore` / `pendingAuthEntry` / `saved_auth` 全部删除。
  - 代价：所有对 `AuthMethod` 的 `match` 会编译报错（正是想要的：编译器指认全部消费点）。
- **方案 ii（保守）** 运行期仍用 `AuthMethod`，仅在持久化 DTO 用 `Option<AuthMethod>`；加载时
  `None → Unset` 语义靠约定。代价：又一次「两份表示」，但只存在于存储边界（anti-corruption layer）。

### 3.5 持久化与兼容

- `SessionStore.projects[].environment` 是唯一持久化载体；`wsl_entries` / `remote_entries` 字段在
  批 4 删除（先保留 `flatten_old_format` 只读迁移一个版本）。
- 旧文件升级路径：`flatten_old_format` 已把 entries 灌进 `projects`（含 auth），保持不变；
  本次修复后这些项目**立刻可见**（渲染不再要求 entries）。

## 4. 取舍：为什么不是 B / C

| | A（本方案） | B（entry 降级为派生投影） | C（补写 remote_entries + hydrate） |
|---|---|---|---|
| 事实份数 | 1 | 2（projects + 派生 entry） | 2（projects + entries 持久化字段） |
| 加第三种环境 | 1 个 variant | 2 处 | 3 处（字段 + hydrate + 分组） |
| 长期风险 | 迁移期兼容 | 派生一致性靠纪律 | 缺陷固化 |

B 的问题不是"错"，而是**同一判据有两个输入端、两种新鲜度**——历史已经漂过一次（本次事故）。
C 直接违反 I1。

## 5. 批次与回滚

| 批次 | 内容 | 可独立回滚 | 备注 |
|---|---|---|---|
| 批 0 | 红测：非 Local 可创建；分组不依赖 entries；save→load 往返 | — | TDD Red |
| 批 1 | `add_project_with_env` + 命令 + 前端创建链 | ✅ | 单独上线**不完整**（见下） |
| 批 2 | `groupProjects` 去 entries + 分组身份 | ✅ | 与批 1 同 PR |
| 批 3 | `AuthMethod::Unset` 收口凭据（D3） | ✅ | 可后置 |
| 批 4 | 删 `wsl_entries` / `remote_entries` 字段与 `connectionStore` 残余 | ✅ | 保留 `flatten_old_format` 一个版本 |

**关键顺序约束**：批 1 只建立存在性，若不同时做批 2，新项目仍会被 `groupProjects` 丢弃 ⇒
批 1 + 批 2 必须同一 PR（或批 2 先行）。批 3 之前 `saved_auth` 仍可读，回滚无损。

## 6. 测试策略

- **Rust 单测**（`#[test]`）：`add_project_with_env(Remote)` 不校验本地路径、`git_info=None`；
  `Local` 仍拒绝不存在路径（回归保护）；`save_session` → `load_session` 往返保留 `Remote` 环境。
- **前端单测**（Vitest）：`groupProjects` 纯函数——无 entries 也能分组；同 host 不同 port 分两组；
  空列表边界。
- **Hook 测试**（`renderHook` + mock `invoke`）：`handleEntryAdd` 调命令、追加 store、失败不落半态。
- **组件测试**：`RemoteDialog` Add 后侧栏出现行（mock invoke 返回 Project）。
- 平台门控：WSL 相关断言按 item 级 `#[cfg]`（红线 10），夹具路径用 `tempdir()`（红线 13）。

## 7. 风险

- `AuthMethod::Unset` 会波及 `ExecTarget::Remote` 的所有消费点（terminal router / git transport /
  LSP materializer）。这是**编译器指认式重构**，但改动面大 ⇒ 独立批次，允许后置。
- 远端路径校验从「本地存在」改为「形态合法」后，用户可能添加不存在的远端目录。缓解：Add 前用
  `list_remote_directories` 的父目录探测做一次存在性提示（非阻断），沿用现有补全命令，不新增后端接口。
