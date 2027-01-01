# Agent Hooks 域（外部 Agent CLI 状态上报）

> `src-tauri/src/agent/hooks/` 与嵌入模板（`templates/neeko-pi-status.ts` /
> `templates/neeko-opencode-status-v2.js`）、`platform/private_file/` 的坐标发布契约。
> 任务源：`10-12-agent-notify`（Phase B 建立，Phase F 多实例修订）；
> `InstallShape` 三种形态与多面模型来自 `10-16-notify-claude-compat` / `10-16-notify-codex`
> （两者均已归档，实测证据摘要已内联到下文各节 —— 不必回查任务目录）。
>
> 与[质量指南](./quality-guidelines.md)的红线互补：本文件只记录本域**特有**的跨层契约
> （Rust 写坐标 ↔ TS 模板读坐标 ↔ 用户终端里的 CLI 进程），通用规则不在此重复。

---

## 场景：多实例坐标共存（endpoint 目录 + 上报端 fan-out）

### 1. Scope / Trigger

- **Trigger**：用户**必须**同时运行打包版 Neeko 与 `pnpm tauri dev`（调试需要）。旧的全局单文件
  坐标 `~/.neeko/agent-hooks/endpoint.env` 在结构上无法同时表示 N 个活实例：后启动者覆写它，
  先退出者留下**死坐标**（端口无监听）；CLI 侧上报前重读该文件 → 全部打到死端口 → fail-open
  静默吞掉 → 症状「刚启动能通知、运行着就不通知」。代码无 single-instance 约束，而工作流要求
  多开 ⇒ 单实例假设被证伪。
- **Scope**：`agent/hooks/endpoint.rs`（发布）、`agent/hooks/server.rs`（spawn + 迁移）、
  `agent/hooks/templates/*`（读取 + fan-out）、`platform/private_file/{unix,default}.rs`（私有目录/文件）、
  `agent/hooks/templates/tests.rs`（模板锚点测试）。

### 2. Signatures

```rust
// endpoint.rs —— 每实例一个坐标文件
pub const ENV_KEY_PORT: &str = "NEEKO_AGENT_HOOK_PORT";
pub const ENV_KEY_TOKEN: &str = "NEEKO_AGENT_HOOK_TOKEN";
pub const ENV_KEY_OVERRIDE: &str = "NEEKO_AGENT_HOOK_ENDPOINT"; // 单文件覆盖（调试/夹具）
pub const ENDPOINTS_DIR_NAME: &str = "endpoints";

pub struct EndpointPublication { pub instance_id: String, pub path: PathBuf, pub port: u16, pub token: String }
impl EndpointPublication {
    pub fn endpoints_dir(neeko_dir: &Path) -> PathBuf;      // {neeko_dir}/agent-hooks/endpoints
    pub fn legacy_endpoint_file(neeko_dir: &Path) -> PathBuf; // 旧单文件路径（仅用于清理）
    pub fn new(neeko_dir: &Path, instance_id: String, port: u16, token: String) -> Self;
    pub fn render(&self) -> String;
    pub fn publish(&self) -> std::io::Result<()>;           // 目录 0700 + 文件 0600 原子写
}
pub fn remove_legacy_endpoint(neeko_dir: &Path) -> std::io::Result<()>; // 幂等一次性迁移

// platform/private_file
pub fn create_private_dir(path: &Path) -> std::io::Result<()>; // unix 0700 / windows no-op
pub fn write_private_atomic(path: &Path, content: &str) -> std::io::Result<()>; // unix 0600 原子替换
```

模板侧（TS/JS，双端同契约）：

```ts
const ENDPOINTS_DIR = process.env.NEEKO_AGENT_HOOK_ENDPOINTS_DIR
  || join(homedir(), ".neeko", "agent-hooks", "endpoints");
// coords() → 扫 endpoints/*.env，返回坐标数组（目录 mtime 缓存；单文件覆盖走 f: 前缀键）
// post()   → Promise.allSettled 对每个坐标各 POST 一次，逐个 fail-open（800ms 超时）
```

### 3. Contracts

- **坐标根目录** `~/.neeko/agent-hooks/endpoints/`（POSIX **0700**），每实例一个文件
  `endpoints/<instance_id>.env`（POSIX **0600**，原子替换）。`instance_id` = 进程启动随机 uuid，
  仅内存持有、仅作文件名。
- **文件格式不变**（`KEY=value` 行 + 尾换行）：
  ```
  NEEKO_AGENT_HOOK_PORT=53124
  NEEKO_AGENT_HOOK_TOKEN=<uuid-v4>
  ```
- **旧单文件 `agent-hooks/endpoint.env` 在启动时删除一次**（`remove_legacy_endpoint`，幂等）——
  避免上报端同时读到新旧两种形态。上报端**只**支持目录形态。
- **退出不删除本实例坐标文件**：删除会制造「重启窗口期回调失败」；死坐标由上报端 fail-open 跳过。
- **上报端 fan-out**：读全部 `*.env` → 逐坐标 POST；单坐标失败（连接拒绝/超时/403）不影响其余
  坐标，也不影响 CLI（`Promise.allSettled` + 每项 `try/catch`）。缓存键 = **目录 mtime**
  （增删/替换文件都会改目录 mtime），不是单文件 inode。
- **单文件覆盖保留**：`NEEKO_AGENT_HOOK_ENDPOINT` 指向单个文件时只读它、不扫目录（调试/测试夹具）。
- **目录权限是威胁模型的一半**：文件 0600 只挡内容；目录若可列（0755），攻击者可枚举实例文件名。
  故目录 0700，经 `platform::private_file` 统一落位（业务码零 `#[cfg]`，红线 10）。

### 4. Validation & Error Matrix

| 场景 | 预期 |
|------|------|
| 两实例先后 publish | 各自 `endpoints/<id>.env` 并存，互不覆写（R6.8 核心不变量） |
| 同实例重复 publish | 覆盖自身文件，无 `.tmp-` 残留 |
| 旧单文件存在 | 启动删除；不存在也成功（幂等）；不触碰 `endpoints/` 新坐标 |
| 坐标目录不存在 | 上报端 `coords()` 返回空数组，零 fetch、不抛错（Neeko 未运行） |
| 某坐标端口已死 | 该坐标 `fetch` 失败被吞掉，其余坐标照常投递 |
| 目录 mtime 未变（内容被替换） | 走 `write_private_atomic` 的 rename → 目录 mtime 变化 → 缓存失效 |

### 5. Good/Base/Bad Cases

- **Good**：打包版 + dev 同开 → pi 触发一次完成/审批 → **两个实例都收到通知**（AC18）；
  关闭 dev 后，打包版继续收到（dev 的死坐标被跳过）。
- **Base**：只开一个实例 → 目录里一个坐标文件，行为与旧单文件等价。
- **Bad**：重新引入全局单文件坐标（`endpoint.env` 作会合点）；上报端只读一个文件；
  目录用默认权限创建（0755）；退出时删除自己的坐标文件。

### 6. Tests Required

- `endpoint.rs`（tempdir 夹具，红线 13）：
  - `two_publications_coexist_without_overwrite`：两实例文件并存、内容互不覆盖（承重用例）。
  - `publish_overwrites_own_file_atomically`：同实例幂等、无 tmp 残留。
  - `remove_legacy_endpoint_is_idempotent_and_keeps_new_coords`：旧文件删、新坐标留、二次调用成功。
  - `publish_sets_owner_only_permissions_on_unix` / `endpoints_dir_is_owner_only_on_unix`：0600 / 0700。
- `templates/tests.rs::embedded_templates_keep_contract_anchors`：模板必须含坐标目录扫描锚点
  （`endpoint::ENDPOINTS_DIR_NAME` + `readdirSync` + `Promise.allSettled`）与单文件覆盖的
  **读取形态**（`"NEEKO_AGENT_HOOK_ENDPOINT ||"`）。**锚点必须承重** —— 裸键名是 plural 目录键
  （`NEEKO_AGENT_HOOK_ENDPOINTS_DIR`）的子串，会被替身通过。
- 真实模板 Node harness（人工/脚本）：两坐标文件 → 两个 POST（死坐标 ECONNREFUSED 静默）；
  目录缺失 → 零 fetch 不抛错；单文件覆盖 → 恰好一个 POST。

### 7. Wrong vs Correct

#### Wrong

```rust
// 全局唯一会合点：多实例互相覆写，退出留死坐标
let path = neeko_dir.join("agent-hooks").join("endpoint.env");
write_private_atomic(&path, &render)?;   // 后启动者覆盖先启动者
```

```ts
// 上报端只读一个文件：读到死坐标 → 全部丢失
const text = readFileSync(ENDPOINT_FILE, "utf8");
await fetch(`http://127.0.0.1:${port}/hook/pi`, { ... });
```

#### Correct

```rust
// 每实例一个文件，退出不删；旧单文件启动时清理一次
let publication = EndpointPublication::new(&neeko_dir, uuid::Uuid::new_v4().to_string(), port, token);
publication.publish()?;                   // {neeko_dir}/agent-hooks/endpoints/<id>.env
```

```ts
// 扫全部坐标，逐个 fail-open
await Promise.allSettled(coords().map(async (c) => {
  try { await fetch(`http://127.0.0.1:${c.port}/hook/pi`, { signal: AbortSignal.timeout(800), ... }); }
  catch { /* fail-open */ }
}));
```

---

## 场景：受管 hook 文件的标记键必须内容寻址（D13）

### 1. Scope / Trigger

- **Trigger**：受管 hook 文件（`~/.pi/agent/extensions/neeko-status.ts` 等）首行带归属标记
  `// @neeko-managed-hook v{...}`；启动收敛 `reconcile_action` 只比这个标记判「是否过期」。
  早期标记键 = `v{CARGO_PKG_VERSION}`（**发布版本**）—— 把「发布版本」与「已装文件是否过期」
  两个生命周期不同的东西绑在一起：只改模板必须手碰发布版本（→ 三处版本漂移），忘了碰
  则已装机器**静默不更新**。
- **Scope**：`agent/hooks/install/shim/`（`content_token` / `render` / `ownership_of`）。

### 2. Signatures

```rust
fn content_token(template: &str) -> String; // "v{应用版本}+{fnv1a_u64:016x}"
fn fnv1a(bytes: &[u8]) -> u64;              // 跨 Rust 版本稳定的内容哈希
fn ownership_of(path: &Path, expected_token: &str) -> Ownership; // 三条路径同口径
```

### 3. Contracts

- 标记键**从被缓存的内容本身派生**（内容寻址）：`v{CARGO_PKG_VERSION}+{hash(模板正文)}`。
  hash 算法必须**跨 Rust 版本/平台稳定**——**禁用 `std::hash::DefaultHasher`**（输出不稳定，
  会让同一模板在不同构建下算出不同键，每次升级误判过期）；用自实现 FNV-1a（无新依赖）。
- 应用版本仍保留在标记里，供人眼辨识；机器比较的是整串。
- 旧标记（无 `+hash`，如 `v1.0.9`）与当前期望键不匹配 → 首启自动重装一次（迁移方向安全）。
- 代价与取舍：内容寻址会覆盖用户对受管文件的手改 —— 但受管文件首行本就写「请勿原地编辑」，
  语义上更正确。

### 4. Validation & Error Matrix

| 场景 | 预期 |
|------|------|
| 同一模板两次 `render()` | 标记键恒等（无随机/时间成分） |
| 模板改一个字节（版本号不变） | 键变 → `version_current=false` → `reconcile_action(want=true)` = `Install` |
| 已装旧纯版本标记（`v1.0.9`） | 不匹配 → 自动重装（迁移） |
| 内容与期望完全一致 | `install_at` = `Unchanged`（幂等，无 mtime 抖动） |
| 无归属标记 / 非 UTF-8 | `Foreign` —— 绝不覆盖 |
| 模板改动（含版本不变） | **不再需要**改 `Cargo.toml` 版本；三处版本保持同步 |

### 5. Good/Base/Bad Cases

- **Good**：改模板正文 → 下次 Neeko 启动自动重装，`Cargo.toml` 不动。
- **Base**：模板未变 → 键一致 → `Unchanged`，不重写。
- **Bad**：标记键用发布版本（漏碰版本 = 静默不更新）；用 `DefaultHasher`（跨版本不稳定）；
  `ownership_of` 不带 `expected_token`（无法算出内容键，退回比版本）。

### 6. Tests Required

- `install/shim/ownership.rs`：`content_token_is_stable_and_content_addressed`（同内容稳定 / 内容变则变 /
  带版本前缀）；`template_body_change_marks_install_stale_without_version_bump`（`install/shape/standalone.rs`，**反证钉子**：
  把 `content_token` 退回 `v{CARGO_PKG_VERSION}` 本用例必红）、`legacy_version_marker_triggers_reinstall`
  （旧纯版本标记判过期）、`fnv1a(b"") == 0xcbf2_9ce4_8422_2325`（钉死算法向量）、
  `install_is_idempotent` / `foreign_file_is_never_touched`（既有不变量不回归）。

### 7. Wrong vs Correct

#### Wrong

```rust
// 发布版本当内容缓存键：改模板必须手碰版本，否则静默不更新
fn version_token() -> String { format!("v{}", env!("CARGO_PKG_VERSION")) }
```

#### Correct

```rust
// 内容寻址：模板字节变 → 键变 → 自动重装；版本号不动
fn content_token(template: &str) -> String {
    format!("v{}+{:016x}", env!("CARGO_PKG_VERSION"), fnv1a(template.as_bytes()))
}
```

---

---

## 场景：名字写回（Neeko → CLI，2026-12，任务 `12-02-cli-session-rename-writeback`）

### 1. Scope / Trigger

- **Trigger**：用户在 Neeko 侧栏给会话改名（`TitleSource::User`），侧栏与 tab 都变了，但 **pi
  自己的会话名仍是旧值** —— Neeko 的改名只写自己的注册表（`agent_sessions.db` + 内存），
  CLI 的名字走另一条通道（pi 的 `sessionManager` / `/name`），此前只读不写。
- **Scope**：`agent/hooks/ingest/handlers.rs`（端点 + `NameResolver`）、`agent/hooks/boot.rs`
  （注入槽）、`app/boot.rs`（装配）、`live_sessions/wiring/hooks.rs::cli_session_name`
  （唯一判据实现）、`templates/neeko-{pi,omp}-status.ts`（写回腿）。

### 2. Signatures

```rust
// handlers.rs —— 拉取方向的抽象（`Deliver` 的对偶）
pub type NameResolver = dyn Fn(&str) -> Option<String> + Send + Sync;
pub fn route_group(app, runtime, sinks, resolver: Arc<NameResolver>) -> RouteGroup;
pub fn route_group_with(deliver, resolver) -> RouteGroup;   // 测试缝，两参

// live_sessions/wiring/hooks.rs —— 唯一的答案来源（组合根注入）
pub(crate) fn cli_session_name(app: &AppHandle, session_id: &str) -> Option<String>;

// 模板（pi / omp 同形）
async function syncSessionName(pi) { /* GET → 幂等 → pi.setSessionName */ }
```

### 3. Contracts

```
GET /hook/{source}/session-name?session=<neeko_session_id>
  header: x-neeko-agent-hook-token   ← 复用既有鉴权门（组级）
  200 {"name": "用户手改的名字"}      ← 仅当该行 title_source == User
  200 {"name": null}                 ← 其余一切：未登记的 source / 未知会话 / 缺参 /
                                       畸形 query（`Query` 抽取器的 400 已归一到 null）
```

1. **只有 `User` 来源可写回**。`Prompt` / `Native` 是 Neeko 对会话的**推断**，写回会把推断
   变成 CLI 的事实，而 CLI 才是主题的生产者。判据只有一份
   （`writable_cli_name`），落在 live_sessions 侧 —— 模板拿不到来源，也不该猜。
2. **`agent::hooks` 不认识 `live_sessions`**：端点只调用注入的闭包，具体实现放在
   `live_sessions::wiring::hooks`，由组合根（`app/boot.rs`）装配。这与 `HookSink` 是同一条
   纪律的两个方向：push 由各域提供 sink，pull 由各域提供 resolver。
3. **恒 `200 {"name": …}`，不是 204**：调用方要区分「别碰 CLI 的名字」与「端点不存在 / 旧实例」；
   `null` 是明确的指令，空 body 只能靠猜。框架级异常仍由该组的 fail-open 策略归一化。
   「恒 200」**包括畸形 query**：`Query` 抽取器的拒绝是 400（axum 既有行为），那会成为本路由的
   第二种出站状态 —— handler 接 `Result<Query<…>, QueryRejection>` 并把拒绝归一成 `null`。
   **这条路由只有一种出站状态**，与上报的「恒 204」是同一条纪律的两个实例。
4. **`source` 必须过白名单**（`validation::registered_source`，与上报共用一个查找）：未登记的
   source 不可能是本应用拉起的 CLI，给它 `null`。不记 warn —— 查询没有答案不是故障，
   而上报被丢弃是（诊断面只有 POST 一处）。这条同时消灭了「多出一条未登记读路径」的不对称。
5. **能力检测在模板侧**：`typeof pi.setSessionName !== "function"` ⇒ 整条跳过。不检测会让异常
   被外层 fail-open 吞掉，把「能力缺失」伪装成「临时失败」。
6. **幂等**：`getSessionName() === name` ⇒ 不设置（否则每回合写一次 `session_info`）。
7. **调用点只有回合边界**（`agent_start` / 完成腿 / `session_start`）。`tool_call` 每回合几十次，
   挂在那儿等于给 CLI 加一轮无用 loopback 请求。代价（有意）：改名在用户下一次发消息时才对
   CLI 可见。
8. **不做 PTY 注入**（往终端打 `/name xxx`）：那会变成"用户输入"、被忙碌的 agent 吞掉，
   还会污染 `has_user_input` 与标题推断的输入面。

### 4. 附带教训：**外部 CLI 的 id 不得做字节切片**

`HookEvent.agent_session_id` 是 CLI 上报的**任意 UTF-8**。`&id[..id.len().min(8)]`（旧日志前缀写法）
在 `日本語…` 上 panic —— 而 panic 点在 `report_*` 的**锁外收尾**里，会让那条上报的 bump / 落盘 /
其余 sink 全部中断，症状是「偶发没更新」，与 id 的语言毫无关系。

- 唯一实现：`common::text::char_prefix`（UTF-8 安全的字符前缀，零分配）+ `live_sessions::log_id::short`
  （日志策略：8 个字符）。`placeholder::short_id` 也复用它。
- **判据只钉在 `short()` 上，不钉在调用点**：`log::info!` 的实参惰性求值（级别未启用时连格式化
  都不发生），所以调用点级用例在测试里「不 panic」而生产里 panic —— 实测退回 `&id[..8]` 时
  注册表那条非 ASCII 用例仍然绿。变异验证见 `log_id::tests::a_non_ascii_id_never_panics`。

### 5. 能力表（哪些 CLI 能写回）

| CLI | 写回 | 依据 |
| --- | --- | --- |
| pi | ✅ `pi.setSessionName(name)` | pi 扩展 API（写进 session header，session selector 立即可见） |
| omp | ✅ 同 API（派生变体，必须同批） | `neeko-omp-status.ts` 与 pi 同扩展面 |
| opencode | ⚠ 待验证 | 插件面只有 `ctx.session.get`；是否有 `update` 未确认，验证后另开任务 |
| claude / codebuddy / qoder / codex | ❌ | hook 是**子进程 shim**（`neeko-report.mjs`），进程里没有 CLI API，且这几家无改名接口 |

### 6. Tests Required

- `tests/unit/http_gateway_test.rs`：`session_name_returns_the_injected_name` /
  `session_name_is_json_null_when_there_is_nothing_to_write` /
  `session_name_requires_the_hook_token`（真引擎真 socket，与上报同一鉴权门）/
  `a_malformed_query_still_answers_json_null`（400 归一）/
  `session_name_is_null_for_an_unregistered_source`（白名单复用）。
- `app::boot::tests::the_name_resolver_is_wired_into_the_hook_endpoint`：**组合根判据**
  （助手本体必须调 `cli_session_name`；该助手必须出现在 `boot(…)` 实参表）。变异验证：
  换成空壳闭包 ⇒ ① 红；实参表里换成 `Arc::new(|_| None)` ⇒ ② 红。两端行为测试在两种变异下**全绿** ——
  这正是它必须存在的原因（与 `the_team_observer_is_a_hook_sink` 同一失效类）。
- `live_sessions::log_id::tests`：`trims_to_the_visible_budget` /
  `a_non_ascii_id_never_panics`（变异验证：退回 `&id[..8]` ⇒ 红）。
- `live_sessions::wiring::hooks::name_tests`：`only_a_user_title_is_written_back_to_the_cli`
  （**变异验证**：去掉 `title_source == User` ⇒ 红）`/ an_empty_title_is_never_written_back`。
- `templates::tests`：`pi_template_writes_the_user_name_back_to_the_cli` /
  `omp_template_writes_the_user_name_back_to_the_cli`（各一条，互不代偿：端点 source 锚点、
  唯一写点、能力检测、幂等判据、调用点落在 `agent_start` handler 体内）。

## 已知遗留（登记未实施）

- **坐标文件无界累积**：文件退出不删、`instance_id` 每次随机 ⇒ `endpoints/` 随每次启动单调增长，
  上报端 fan-out 数无上限。短期无感（每文件约 60B、死坐标即时失败），长期会让每次上报并发
  fetch 数无界增长，极端触发 CLI 侧 EMFILE（与「绝不阻塞 CLI」相抵）。
  **推荐修法**：坐标文件增写 `NEEKO_AGENT_HOOK_PID` + host，启动时按「同 host 且 pid 已死」剪除
  （pid 存活判定只会误留死文件、不会误删活实例，方向安全）；可选 fan-out 上限兜底。

---

## 场景：受管 CLI 的两种接入形态（`InstallShape`）

> 任务源：`10-16-notify-claude-compat`（2026-10-16）。此前本域只覆盖「独立文件即插拔」一种形态。

### 1. Scope / Trigger

- **Trigger**：要接入的 CLI 把 hook 面放在**用户既有配置文件**里（`~/.claude/settings.json` 的
  `hooks` 键），而不是「一个独立文件就是全部」。此时「只写自己的文件」这条客人义务不够用了。
- **Scope**：`agent/hooks/targets/`（`shape.rs` 形态数据）、`agent/hooks/install/config/json.rs`（JSON 纯函数）、
  `agent/hooks/install/`（`selection.rs` 选择 + `dispatch.rs` 分派 + `shape/*` 按形态写）、`agent/hooks/templates.rs`（模板门面）、
  `platform/hook_command/`（命令渲染）、`agent/hooks/settings.rs`（逐 CLI 开关）。

### 2. Signatures

```rust
// targets/shape.rs —— 接入形态是**数据**，不是通用模块里的 CLI 分支
pub enum InstallShape {
    /// 独立文件即插拔：只写一个受管文件，绝不碰用户既有配置（opencode / pi / omp）。
    Standalone,
    /// 独立 shim 文件 + 结构化插入点：shim 仍是独立文件，
    /// 但需把 hook 条目插入用户既有的 `settings_file`（claude / codebuddy / qoder / codex）。
    Structured { settings_file: &'static str, entries: &'static [HookEntry] },
}

/// 一条结构化插入点：CLI 原生事件名 → 语义 event_key 的纯数据映射。
pub struct HookEntry {
    pub native_event: &'static str,
    /// `None` = **不写该字段**（不是写空串 —— 语义不同）。
    pub matcher: Option<&'static str>,
    pub event_key: &'static str,
}

// install/config/json.rs —— 纯 JSON 变换，零 IO（IO / 原子写 / 权限在 install/shim 外层）
pub enum MergeAction { Insert, Remove }
pub enum MergeOutcome { Changed, Unchanged, Removed, Noop }
pub fn apply(config: &mut serde_json::Value, native_event: &str,
             matcher: Option<&str>, command: &str, action: MergeAction) -> MergeOutcome;

// install/selection.rs + dispatch.rs —— 按形态分派
pub fn install_selected(enabled: impl Fn(&str) -> bool) -> Vec<HookApplyOutcome>;
pub fn uninstall_selected(enabled: impl Fn(&str) -> bool) -> Vec<HookApplyOutcome>;

// platform/hook_command/ —— shim 启动命令的平台渲染（红线 2/10）
pub fn render_report_command(shim: &Path, source: &str, event_key: &str) -> Option<String>;
pub fn resolve_node() -> Option<String>;
```

### 3. Contracts

**为什么用 `command` hook + shim，而不用 `{"type":"http"}` hook**（`10-16` design T8）：

> **坐标是动态的（`bind :0` 随机端口 × N 个活实例），配置是静态的（写死在用户文件里）。
> 二者不可调和 ⇒ 必须有运行时解析坐标的中间层。**

http hook 的 URL 无法表达多实例（`10-12` R6.8），故一律走 `command` + 稳定路径的 shim。

**shim 契约（Rust ↔ JS 是同一契约的两端，改一端必须同步另一端）**：

```
argv:  <source> <event_key>      ← 语义键由 argv 传入，shim 零 per-CLI 事件名知识
stdin: CLI 的 hook input JSON（Claude Code 规范；Codex 字段名同形）
env:   NEEKO_AGENT_HOOK_ENDPOINT / NEEKO_AGENT_HOOK_ENDPOINTS_DIR（调试/夹具覆盖）
出站:  POST http://127.0.0.1:{port}/hook/{source}   header: x-neeko-agent-hook-token
退出:  永远 0（非零退出会被 CLI 当作阻断/失败，违反「绝不阻塞用户 agent」）
```

**关键不变量：shim 不得认识任何 CLI 原生事件名** —— `(原生名 → event_key)` 的翻译
全部落在 `HookEntry` 数据表。护栏：`report_shim_keeps_contract_anchors_and_knows_no_native_events`。

**结构化合并的四条不变量**（`install/config/json.rs`，各一个单测）：

1. **他人条目逐字保留**（同事件下 orca / clawd / superset 的条目不受影响，含 `http` 型）；
2. **fail-safe**：配置非对象 / `hooks` 非对象 / 事件值非数组 → `Noop` 且原样保留，
   调用方据此**跳过写盘**（不留「shim 已装但条目没进去」的半成品）；
3. **幂等 + 收敛**：同 command 重复插入 → `Unchanged`；多条自家条目 → 收敛到恰好一条；
4. **空数组删键**：移除后 `hooks.<event>` 为空则删该键，不留空壳。

**自家条目识别**：`command` 里的 shim **路径段**（`SHIM_MARKER`，需被 `/` `\` `'` `"` 前置）。
判据是路径段而非裸子串 —— 否则 `node neeko-status.mjs`（相对路径、非 Neeko 生成）会被误判，
导致我们去删改别人的 hook。**不往 CLI schema 里塞私有字段**（会被 CLI 拒载）。

**权限继承**：改写用户既有配置文件必须**保留原权限位**
（`platform::private_file::write_atomic_preserving_mode`）。无条件写 0600 会把用户的 0644
静默降权；无条件写 0644 会把用户的 0600 静默泄漏。

**两个开关的分工**（勿合并）：

| 开关 | 位置 | 语义 |
| --- | --- | --- |
| `cli_hooks` | `NotificationSettings`（通知核心域） | **主开关**：「用户是否同意 Neeko 装 hook」。默认 `false` |
| `agentHookSources` | `config.json`（agent 域） | **逐 CLI 覆盖**：`{"claude": false}`；键缺失 ⇒ 跟随主开关 |

生效判定：`effective(cli) = master && sources.get(cli).unwrap_or(true)`。
**业务身份（CLI 名字）必须归业务域** —— 写进通知核心域会让核心域出现 CLI 分支
（`10-16` 父任务 T4 禁止），且与「核心域零改动」验收冲突。

### 4. Validation & Error Matrix

| 场景 | 预期 |
|------|------|
| 用户配置不存在 | `Skipped`，**不创建** CLI 的配置目录（客人不喧宾） |
| 用户配置非 JSON / `hooks` 非对象 | `Skipped`，**两个文件都不写**（fail-safe） |
| 同名他人文件（`Standalone`） | `Skipped`，绝不覆盖 |
| 解析不到 `node` | `Skipped("cannot resolve node executable")` |
| `source` / `event_key` 含非法字符 | `render_report_command` 返回 `None`（token 白名单，防注入） |
| 只有 shim 无条目 / 只有条目无 shim | `installed == false`（不生效才诚实） |
| 用户配置 0600 | 改写后仍 0600（权限继承） |

### 5. Good/Base/Bad Cases

- **Good**：`HOOK_TARGETS` 加一行 `Structured { settings_file, entries }` 即接入一个新
  Claude 兼容 fork；`entries` 复用 `CLAUDE_COMPAT_ENTRIES`（`&` 取址，指针判据可断言共享）。
- **Base**：`Standalone` 形态完全沿用旧路径（`install_at` 分派后行为零漂移）。
- **Bad**：把 `{"claude": false}` 写进 `NotificationSettings`（核心域出现 CLI 名字）；
  用 `{"type":"http"}` hook（静态 URL 无法表达多实例）；在通用模块写
  `if target.source == "codex"`（违反红线 15，应作为数据/形态声明）。

### 6. Tests Required

- `install/config/json.rs`：四条不变量各一（`insert_preserves_foreign_entries_verbatim` /
  `malformed_config_is_never_destroyed` / `insert_is_idempotent` + `insert_converges_duplicate_own_entries` /
  `remove_prunes_event_key_when_only_ours`）+ `ownership_detection_covers_both_shapes`（路径段判据）。
- `install/shape/structured.rs`：`structured_install_writes_shim_and_entry_preserving_others` /
  `structured_install_leaves_everything_untouched_on_malformed_config`（**反证钉子**：先写 shim 再 merge 本用例必红）/
  `structured_install_preserves_settings_permissions`（Unix）/ `structured_status_requires_both_shim_and_entry` /
  `structured_uninstall_removes_entry_and_shim` / `report_shim_keeps_contract_anchors_and_knows_no_native_events`。
- `targets/tests.rs`：`claude_compat_sources_share_one_entries_table`（**指针相等**，防复制三份漂移）/
  `claude_compat_entries_never_map_notification`（U4 反证钉子）/
  `omp_variant_omits_ui_prompt_and_keeps_other_legs`（U1 反证钉子）。
- `platform/hook_command/`：`unsafe_tokens_are_rejected` / `quote_handles_spaces_and_single_quotes`。
- `settings.rs`：`master_off_disables_everything` / `per_cli_override_disables_only_that_one` /
  `override_true_does_not_bypass_master` / `malformed_overrides_are_tolerated`。

### 7. Wrong vs Correct

#### Wrong

```rust
// ❌ 把 CLI 身份与形态分支写进通用模块
if target.source == "claude" {
    merge_into_settings_json(...)
} else {
    write_standalone_file(...)
}
```

#### Correct

```rust
// ✅ 形态是数据；writers 只按形态分派，零 CLI 名字
match &target.shape {
    InstallShape::Standalone => install_standalone(target, dir),
    InstallShape::Structured { settings_file, entries } =>
        install_structured(target, dir, settings_file, entries),
}
```

---

## 已知遗留（`10-16-notify-claude-compat` 登记）

- **Claude 系无「等待输入」事件**：`Notification` 事件的 `matcher` 在 Claude Code 规范里
  **不生效**（规范原文：`UserPromptSubmit, Notification, Stop, SubagentStop: matcher is not used`），
  映射它会让所有空闲提示误报为 `input_requested`。故不映射 ——
  「等待用户行动」由 `PermissionRequest` 覆盖。若未来某 CLI 提供可靠的「等待输入」事件，
  加一行 `HookEntry` 即可。
- **OMP 无 `ui_prompt_start`**：OMP 与 pi 同扩展 API 但少此事件（二进制 0 命中
  `withUIPrompt` / `emitUIPromptEvent` / `UIPromptStartEvent`），故 OMP 用 pi 模板的**派生变体**
  （`templates/neeko-omp-status.ts`）。OMP 升级若补上该事件，删变体改引 pi 模板即可。
- ~~**Codex 未接入**~~ → **已由 `10-16-notify-codex` 实施**（双面：`notify` + `hooks.json`）。
  原判据（「Rust 二进制 + 配置跨 JSON/TOML + 有信任门」）成立但结论已过时 ——
  信任门通过只读探针处理，见下方两节。
- **四家 Claude 兼容 CLI 的实机通知未逐个验证**（`10-16-notify-claude-compat` AC6）：
  OMP / Claude / CodeBuddy / Qoder 各家需登录态才能跑真实轮次，自动化不可达。
  e2e 通道本身已由 Codex 侧打通（真 CLI → shim → ingest POST）。

---

## 场景：`InstallShape::NotifyArgv`（Codex 的 `notify` 通道）

> 任务源：`10-16-notify-codex`（2026-10-16）。同一子任务推翻了原「`hooks.json` + 信任哈希」设计，
> 依据与证据已内联到下方 §3/§8（信任哈希不可反推、信任门是执行级硬门、`notify` 绕过信任门）。

### 1. Scope / Trigger

- **Trigger**：要接入的 CLI 有「一条命令 + 一串 argv」形态的**通知钩子**（Codex 的 `notify`），
  而不是「按事件名分组的 hook 对象」。它既不是 `Standalone`（不是独立文件即插拔），
  也不是 `Structured`（不是嵌套对象 + matcher），故需要第三种形态。
- **Scope**：`agent/hooks/targets/`（形态数据）、`agent/hooks/install/config/toml.rs`（TOML 纯函数）、
  `agent/hooks/install/shape/notify_argv.rs`（第三分支）、`platform/hook_command`（argv 形态渲染）、
  `agent/hooks/templates/neeko-report.mjs`（双来源载荷）。

### 2. Signatures

```rust
// targets/shape.rs
NotifyArgv { config_file: &'static str, key: &'static str }   // codex: ("config.toml", "notify")

// install/config/toml.rs —— 纯字符串变换，零 IO
pub enum TomlMergeAction { Insert, Remove }
pub enum TomlMergeOutcome { Changed, Unchanged, Removed, Noop }
pub fn apply_notify(text: &str, key: &str, entry: &[String], action: TomlMergeAction)
    -> (String, TomlMergeOutcome);
pub fn read_notify(text: &str, key: &str) -> Option<Vec<String>>;
pub fn notify_is_current(text: &str, key: &str, entry: &[String]) -> bool;
pub fn entry_targets_shim(entry: &str) -> bool;   // 路径段判据（与 merger 同源）

// platform/hook_command —— argv 形态（不经 shell）
pub fn report_argv(shim: &Path, source: &str, event_key: &str) -> Option<Vec<String>>;
```

### 3. Contracts

**形态语义**：`notify` 是「**一条命令的 argv**」，不是「命令列表」——
`notify = [exe, arg1, ...]`，CLI 执行 `exe arg1 ... <json>`（JSON 追加为**最后一个参数**）。

**由此推出一条硬结论**：**不能把自家 argv 追加到用户已有的 `notify` 后面** ——
那会变成 `用户的exe 用户的args 我们的exe 我们的args`（垃圾命令）。
故用户已有**非自家** `notify` 时一律 `Noop`（不覆盖、不追加）：宁可不装。

**`notify` 与 `Structured` 的四处差异**（不可共用一个变体）：

| | `Structured`（Claude 系） | `NotifyArgv`（Codex） |
| --- | --- | --- |
| 格式 | JSON 嵌套对象 | TOML 数组键 |
| 语义 | 按事件名分组，一个配置可携带多条 | **一条 argv**，只能有一条 |
| 载荷投递 | stdin | **argv[last]** |
| 合并算法 | 逐事件 merge + matcher | 单键整体替换 / 删除 |

**`status` 语义差异**：`NotifyArgv` 指向的是 **shim 路径**而非嵌入内容，
故**没有「文件过期」概念**（shim 内容变了行为自然跟着变）—— `version_current` 只比 argv。

**shim 载荷双来源**（两种 CLI 投递形态不同，同一个 shim 都支持）：

```
Claude 面：argv = [shim, source, event_key]          载荷来自 stdin
Codex  面：argv = [shim, source, event_key, <json>]   载荷来自 argv[3]
```

解析顺序：**先试 argv，再回退 stdin**（顺序不可交换 —— Claude 面 argv[4] 恒 undefined，
自然落到 stdin；Codex 面 stdin 可能是 TTY/已关闭）。`source` / `event_key` 两路取法一致
⇒ shim 仍零 per-CLI 知识。

**⚠️ TOML 表作用域**（实施期实测踩坑，最易错的一条）：

> **在新键插入 `[table]` 之前，绝不能追加到文件末尾。**

TOML 的**表作用域延续到下一个表头**。用户 `~/.codex/config.toml` 末尾通常是
`[hooks.state."…"]` —— 在末尾追加的 `notify` 会落在**那个表内部**，不是顶层键。
症状极隐蔽：**文件看起来写对了**（字符串包含成立），但解析后顶层没有该键
（Codex 因此从不调用 shim）。`tomllib` 实证：

```
notify at EOF        → 顶层有 notify? False   （实际落在 hooks.state.<key>.notify）
notify before tables → 顶层有 notify? True
```

故 `top_level_insert_offset()` 的判据是**第一个 `[` 开头的行（允许前导空白）之前**；
无表头时文件末尾即顶层键区。

**→ 测试形态要求（两条，缺一不可）**：

1. **oracle 用解析器回读**，不是字符串包含 ——
   `toml::from_str` 后断言顶层键存在、且不落进任何子表。
   用 `contains("notify = ")` 会漏掉表作用域错误。
2. **同时断言两个面**：配置条目 **与** 落盘的 shim 文件。
   2026-10-16 用户实测「装了但没通知」的根因是 `install_notify_argv` **只写配置不写 shim** ——
   而当时三条测试全都只断言配置文本，**没有一个看 shim 是否存在**。
   → 安装/卸载/状态三处都必须覆盖两个面（见下方 Error Matrix 与 Tests Required）。

**文本级而非解析-重序列化**（同「权限继承」的理由）：`config.toml` 含用户敏感内容与个人格式，
`toml::to_string` 会重排键序、丢注释、改引号风格 → AC4「逐字不变」无法保证。
文本级只插入/删除**那一行**，其余字节原样搬运（测试判据：删掉新增行后与原文逐字节相等）。

### 4. Validation & Error Matrix

| 场景 | 预期 |
|------|------|
| 键不存在 | Insert 在**第一个表头之前**插入一行（语义回读验证属于顶层） |
| 值是自家 argv 且完全一致 | `Unchanged`（零改写） |
| 值是自家 argv 但不一致（如 shim 路径变） | 整条替换（收敛，不留两条） |
| 值是**非自家** argv | `Noop` + 原样（不覆盖 —— 见 §3 硬结论） |
| 空数组 `notify = []` | 视为「没有命令」→ 填上我们的 |
| 值非数组（字符串 / 内联表 / 整数） | `Noop` + 原样（fail-safe） |
| 跨行数组 / 单引号字面量 / 数组后跟杂项 | `Noop` + 原样（不支持就不改） |
| 行内注释（`notify = [] # 备注`） | 解析容忍，正常填充 |
| 注释行 / `xnotify` / `notify_extra` | 不匹配（判据是行首为键名且后接 `=`） |
| 移除时本就没有 / 非自家 | `Noop`（不产生噪音回执行） |
| 移除自家 | 整行删除（留 `notify = []` 会让 Codex 执行空命令） |
| 配置不存在 | `Skipped` + **不创建** |
| **配置条目在但 shim 文件缺失** | `installed == false`（不撒谎）；`install` 必须**补写 shim**（不能因配置 merge 得 `Unchanged` 就提前返回） |
| 卸载 | **两个面都清**（删条目 + 删 shim），任一有动作即报 `Removed`，不留孤儿 |

### 5. Good/Base/Bad Cases

- **Good**：`HOOK_TARGETS` 加一行 `NotifyArgv { config_file, key }` 即接入同类 CLI；
  `report_argv` 与 `render_report_command` 共用 node 解析与 token 校验（只差交付形态）。
- **Base**：用户 `config.toml` 无 `notify` → 插入到顶层键区，其余内容逐字节不变。
- **Bad**：追加到文件末尾（落入最后一个表 —— 本任务实测的 bug）；
  把自家 argv 追加到用户已有 `notify` 后面（垃圾命令）；
  用解析-重序列化改用户配置（丢格式）；
  测试用字符串包含断言（抓不住表作用域错误）。

### 6. Tests Required

- `install/config/toml.rs`（19 条）：`insert_lands_at_top_level_even_when_file_ends_with_a_table`
  （**关键回归钉子** —— 反证：退回「追加末尾」必红）、`inserted_key_sits_before_the_first_table_header`、
  `insert_into_flat_file_without_tables`、`insert_skips_when_user_has_own_notify`、
  `insert_is_idempotent`、`insert_converges_stale_own_entry`、`non_array_value_is_untouched`、
  `unsupported_shapes_are_untouched`、`comments_and_similar_keys_are_not_matched`、
  `remove_prunes_the_whole_line`、`escape_round_trips_backslashes_and_quotes`、
  `append_handles_missing_trailing_newline`、`inline_comment_after_array_is_tolerated`。
- `install/shape/notify_argv.rs`（**两个面都要断言**）：
  `notify_install_writes_both_shim_file_and_config_entry`（**反证钉子**：删掉 shim 写入必红）、
  `notify_install_repairs_missing_shim_when_config_already_correct`（**反证钉子**：
  只在 merge `Changed` 时写盘必红）、`notify_status_requires_shim_file_too`、
  `notify_uninstall_removes_shim_file_too`、
  `notify_install_writes_argv_entry_preserving_rest` /
  `notify_install_is_idempotent` / `notify_install_skips_when_config_absent` /
  `notify_install_skips_when_user_has_own_notify` / `notify_install_preserves_config_permissions`（Unix）/
  `notify_status_tracks_entry_presence_and_argv` / `notify_uninstall_removes_own_entry_only` /
  `notify_uninstall_leaves_user_own_notify`。
- `targets/tests.rs`：`codex_has_both_notify_and_hooks_json_faces`（**AC1 反证钉子**：缺任一面必红）
  / `codex_dir_honors_codex_home_env`。
- `platform/hook_command`：`report_argv_shapes_plain_array_without_quoting` /
  `report_argv_rejects_unsafe_tokens`（两形态共用白名单）。
- shim：`report_shim_keeps_contract_anchors_and_knows_no_native_events`（含 `process.argv` 锚点）。
- **e2e（人工）**：真机 Codex → shim → ingest 收到 `turn_completed`（2026-10-16 已打通一次）。

### 7. Wrong vs Correct

#### Wrong

```rust
// ❌ 只写配置面、不写 shim 文件（2026-10-16 实测的 bug）：
// config.toml 指向不存在的脚本 → CLI 每次调用都失败，而回执却是 Applied
let (updated, merge) = toml_merger::apply_notify(&text, key, &entry, Insert);
if merge == Changed {
    write_atomic_preserving_mode(&config_path, &updated)?;   // ← shim 从未落盘
}
```

```rust
// ❌ 追加到文件末尾：TOML 表作用域会让它落进最后一个 [table] 内部
out.push_str(text);
out.push_str(&format!("notify = [...]\n"));
```

```rust
// ❌ 用户已有 notify 时追加自家 argv → 变成垃圾命令
// 用户的: notify = ["/their/tool.sh", "--flag"]
// 追加后: notify = ["/their/tool.sh", "--flag", "/usr/bin/node", "/a/neeko-status.mjs", ...]
```

```rust
// ❌ 测试用字符串包含（抓不住上面的表作用域 bug）
assert!(after.contains("notify = "));
```

#### Correct

```rust
// ✅ 两个面都落盘：先 shim（配置指向它），再配置；
//    且「配置已对但 shim 缺失」也要补写（否则早期故障态永不修复）
let shim_current = read(&shim_path).is_ok_and(|c| c == render(target.template));
match merge {
    Unchanged if shim_current => Unchanged,
    Unchanged => { write_shim()?; Applied }        // 只补文件面
    Changed => { if !shim_current { write_shim()?; } write_config()?; Applied }
}
```

```rust
// ✅ 插入到第一个表头之前（无表头则末尾）
let at = top_level_insert_offset(text);
out.push_str(&text[..at]);
out.push_str(&render_key_line(key, entry));
out.push_str(&text[at..]);
```

```rust
// ✅ 用户已有非自家 notify → 不动
if !ours && !items.is_empty() {
    return (text.to_string(), TomlMergeOutcome::Noop);
}
```

```rust
// ✅ oracle = 解析器回读（语义层）
let parsed: toml::Value = toml::from_str(&after).expect("valid TOML");
assert!(parsed.get("notify").is_some(), "必须在顶层");
```

### 8. 探测安全（本次事故的固化教训）

**任何会写 CLI 配置的探测必须先设 `CODEX_HOME=<tempdir>`**。
实测：`codex exec -c <key>=<value>` 的 `-c` 覆盖**会被写回** `~/.codex/config.toml`
（配置持久化，不是纯内存）—— 本任务期间两次探测因此污染了用户真实配置
（多了一个 `[projects."…"]` 块与一行 `notify`），已恢复。

同类风险适用于任何「CLI 会自动持久化其配置」的场景：探测前先确认
「这个环境变量能否把配置重定向到沙箱」，不能则先备份并在探测后逐字核对。

---

## 场景：一个 CLI 可以有**多个接入面**（`HookTarget::shapes`）

> 任务源：`10-16-notify-codex`（2026-10-16 A 方案）。**修正了本文件上一节「一个 CLI 一个 `shape`」的隐含假设。**

### 1. Scope / Trigger

- **Trigger**：Codex 有**两条互不替代**的通知通道：
  1. `notify`（`config.toml` 数组键）→ 只报**轮次完成**，**零交互即装即用**；
  2. `hooks.json` 的 `PermissionRequest`/`Stop`/`StopFailure` → **审批/失败**，但受**信任门**约束。

  只接其一会**功能性缺失**：只接 (1) 拿不到审批通知；只接 (2) 在用户未确认信任时
  **一条都收不到**（连完成通知都没有）。
- **Scope**：`agent/hooks/targets/shape.rs`（`HookTarget::shapes`）、`agent/hooks/install/status.rs`
  （`shape_status`）、`agent/hooks/install/dispatch.rs`（`install_at` / `uninstall_at` / `combine_outcomes`）。

### 2. Signatures

```rust
pub struct HookTarget {
    pub source: &'static str,
    pub file_name: &'static str,
    pub template: &'static str,
    pub dir: fn() -> Option<PathBuf>,
    /// 该 CLI 的**全部接入面**（一个 CLI 可有多条通道）。
    pub shapes: &'static [InstallShape],
}

// install/dispatch.rs —— 面聚合
fn shape_status(target, dir) -> (bool, bool);          // installed = 所有面都在位
fn install_at(target, dir) -> HookApplyOutcome;        // 遍历面 → combine_outcomes
fn uninstall_at(target, dir) -> Option<HookApplyOutcome>;
fn combine_outcomes(target, outcomes) -> HookApplyOutcome;  // Failed > Applied > Skipped > Removed > Unchanged
fn trust_probe(target, dir) -> Option<bool>;           // None=不适用 / Some(true)=已确认 / Some(false)=待确认
fn camel_to_snake(name: &str) -> String;               // Codex 信任键用 snake_case 事件名
```

**`HookInstallStatus` 新增字段**：

```rust
pub trusted: Option<bool>,   // None = 该 CLI 无信任概念；false = 已装但用户未确认（功能不生效）
```

### 3. Contracts

**为什么不能代写信任哈希**（spike 实测结论，别重走这条路）：

| 尝试 | 结果 |
| --- | --- |
| 枚举 45 个候选 hash 输入格式 | **全部不匹配** 真实 `trusted_hash` |
| `-c bypass_hook_trust=true` / `-c hooks.bypass_hook_trust=true` | ❌ 探针未触发 |
| `--dangerously-bypass-hook-trust` | ❌ 未触发 |

二进制只暗示输入是「normalized hook identity 的 TOML 序列化」——**内部实现、非稳定契约**。
故只能是**只读探针**：探测状态、如实向用户展示，代用户决策走 TUI 一次性确认。

**面聚合**：`installed` 是**所有面**的与（缺任一 = 未安装）。
理由：只报部分面就位 = 撒谎，且会掩盖「审批通知没生效」—— 又一次「装了但没通知」。

**回执聚合优先级**：`Failed` > `Applied` > `Skipped` > `Removed` > `Unchanged`；
多面时 `detail` 汇总各面非空说明（用户需要知道**哪个面**出了问题）。

**`trust_probe` 的判据必须精确到「我们自己的条目」**（**这是本轮抓到的第二个真 bug**）：

> `hooks.json` 是**共享文件**。用户机实测（2026-10-16）它同时被 superset 等他人工具占用，
> 且**他人的 hook 已被信任**（`[hooks.state]` 里有 `<path>:stop:0:0`、
> `<path>:session_start:0:0` 等键）。若只判「有没有以我们 `hooks.json` 路径开头的键」，
> 会命中**他人的**键 → 谎报「已确认」→ 用户看到「已安装」却收不到审批通知。

正确判据：算出**我们每条条目**的期望键并逐个检查 ——
`<abs path>:<event_snake>:<group_idx>:<hook_idx>`，
其中 `group_idx`/`hook_idx` 是条目在 `hooks.<Event>[]` 数组里的位置（用
`merger::command_targets_shim` 定位自家条目）。
**只读**：绝不代写 hash（不可反推，且是 Codex 内部契约）。

**`settings_file` 缺失时的三态区分**（**本轮抓到的第三个真 bug**）：

`read_settings` 的 `None` 涵盖三种语义完全不同的情况，必须分开：

| 状态 | 行为 | 理由 |
| --- | --- | --- |
| 文件**不存在** 且 **CLI 目录在** | **创建**空壳 `{"hooks":{}}` 并继续 | 实测：Codex 的 `~/.codex/` 通常存在（`config.toml`/`auth.json`/`sessions/` 都在），而 **`hooks.json` 往往不存在**。沿用「文件不在就 `Skipped`」→ 审批面**静默缺失**且设置页看不出 |
| 文件**存在但不可解析** | `Skipped` + 原样保留 | **绝不覆盖用户内容**（fail-safe） |
| **CLI 目录不存在** | `Skipped`，不代建目录 | 客人不喧宾（既有契约） |

### 4. Validation & Error Matrix

| 场景 | 预期 |
|------|------|
| 双面 CLI（Codex）首次安装 | 两个面都落盘；`installed=true`；`trusted=Some(false)` |
| 缺任一面的文件/条目 | `installed=false`（不撒谎） |
| 他人信任键存在、我们的不存在 | `trusted=Some(false)`（**不得**因他人的键谎报 true） |
| `hooks.json` 不存在但 `.codex/` 存在 | **创建**并安装（非 `Skipped`） |
| `hooks.json` 存在但非法 JSON | `Skipped` + 逐字保留 |
| `.codex/` 不存在 | `Skipped`，不建目录 |
| 卸载 | 两个面都清；任一有动作即 `Removed` |
| 无 `hooks.json` 面的 CLI | `trusted=None`（UI 不展示信任态） |

### 5. Good/Base/Bad Cases

- **Good**：Codex 的 `shapes` = `[NotifyArgv, Structured{hooks.json}]`。
  设置页显示「已安装 — needs confirmation in the CLI」直到用户确认。
- **Base**：只有一个面的 CLI（claude/pi/omp）→ 行为与单 `shape` 时代完全等价。
- **Bad**：把一个 CLI 建模成单 `shape`（会丢通道）；
  信任判据用「路径前缀」（会被他人键命中）；
  把「文件不存在」与「不可解析」归到同一个分支（会覆盖用户坏文件）。

### 6. Tests Required

- `install/dispatch.rs`：`dual_face_install_writes_every_face`（**反证**：只处理第一个面必红）、
  `dual_face_uninstall_clears_every_face`、`partial_faces_report_not_installed`、
  `combine_outcomes_uses_strictest_status`、
  `trust_probe_requires_our_own_entry_keys`（**反证钉子**：只判路径前缀必红）、
  `camel_to_snake_matches_codex_key_format`、
  `structured_install_creates_missing_settings_file_when_dir_exists`（**反证**：缺失即 Skipped 必红）、
  `structured_install_never_overwrites_unparseable_existing_file`（**反证**：不区分三态必红）。
- `targets/tests.rs`：`codex_has_both_notify_and_hooks_json_faces`（**反证**：缺任一面必红）。
- 前端：`describeHookStatus`（`trusted: false` → 必须显示「needs confirmation」）。

### 7. Wrong vs Correct

#### Wrong

```rust
// ❌ 单 shape：Codex 只能接一条通道（丢完成或丢审批）
pub shape: InstallShape,

// ❌ 信任判据用路径前缀：会被他人的信任键命中（hooks.json 是共享文件）
let prefix = format!("[hooks.state.\"{}", hooks_json.display());
Some(state.lines().any(|l| l.starts_with(&prefix)))

// ❌ 把「不存在」与「不可解析」归到一起：会覆盖用户的坏文件
let Some(config) = read_settings(&path) else { return Skipped };
```

#### Correct

```rust
// ✅ 多面 + 面聚合（installed = 所有面都在位）
pub shapes: &'static [InstallShape],

// ✅ 信任判据精确到自家条目的期望键
state.contains(&format!("[hooks.state.\"{path}:{snake}:{gi}:{hi}\"]"))

// ✅ 三态区分：不存在→创建（目录在时）；不可解析→保留；目录不在→跳过
match read_settings(&path) {
    Some(c) => c,
    None if !path.exists() && dir.is_dir() => json!({ "hooks": {} }),
    None => return Skipped,
}
```

---

## 场景：ingest 传输层已迁到进程内 HTTP 网关（`crate::server`）

> 任务源：`10-17-cs-http-gateway`（2026-10-17）。**wire 契约逐字节不变**，变的是谁在做 HTTP。

### 1. Scope / Trigger

- **Trigger**：C/S 化——进程内常驻一个 HTTP 服务端，后续任何客户端形态（本机 CLI / Web / 其他端）
  经同一套「鉴权门 → 路由组 → 内核」接入，不再各自造服务与鉴权。hooks ingest 是这套架构的
  **第一个落脚点**，不是它的定义域。
- **Scope**：`src-tauri/src/server/`（引擎 + 门 + 路由组契约）、
  `agent/hooks/ingest/`（8 文件，按「一次请求经过的顺序」+ 正交关注点分层：
  `handlers` 路由组 + 消费者装配 / `validation` 准入校验 / `event` 事件契约 /
  `notify` 通知投影 / `dispatch` 通知消费者（投递链的唯一有副作用实现）/
  `attribution` 归属 / `endpoint` 坐标）、
  `agent/hooks/boot.rs`（bind → 建门 → 建组 → serve 接线）。
  **文件命名判据**：文件名必须回答「它做什么」，而不是「它属于哪个抽象层」——
  「kernel」是 OS 术语、「contract」是抽象分类词，两者都不描述行为，故不用作文件名。

### 2. Signatures

```rust
// server/mod.rs —— 基础设施层（零业务、零 tauri）
pub use engine::{serve, ServerConfig, ServerHandle};
pub use gate::{AuthGate, CredentialExt, HeaderToken};
pub use group::{FailurePolicy, RouteGroup};

pub fn serve(runtime: &AppRuntime, config: ServerConfig,
             gate: Arc<AuthGate>, groups: Vec<RouteGroup>) -> std::io::Result<ServerHandle>;

// agent/hooks/ingest/validation.rs —— 准入边界：白名单 → JSON → 会话身份（纯函数、无 IO）
pub const TOKEN_HEADER: &str;                                  // wire 契约常量（模板锚点测试消费）
pub fn validate(source: &str, body: &[u8], sink: impl FnMut(&str, HookEvent));

// agent/hooks/ingest/event.rs     —— HookEvent：上报事件契约（公共数据资产）
// agent/hooks/ingest/handlers.rs  —— handler + RouteGroup 声明 + 投递隔离
pub fn route_group(app: AppHandle, runtime: Arc<AppRuntime>, sinks: Vec<HookSink>) -> RouteGroup;
pub fn route_group_with(deliver: impl Fn(&str, HookEvent) + Send + Sync + 'static) -> RouteGroup; // 测试缝

// agent/hooks/ingest/dispatch.rs  —— 投递链（广播给 N 个 sink；消费者表由组合根装配）
/// 一个 hook 事件的**消费者**：`(app, 上报来源, 已解析事件)`。本层不认识任何具体域。
pub type HookSink = Arc<dyn Fn(&AppHandle, &str, &HookEvent) + Send + Sync>;
pub fn via_blocking_pool(app: AppHandle, runtime: Arc<AppRuntime>, sinks: Vec<HookSink>)
    -> impl Fn(&str, HookEvent) + Send + Sync + 'static;   // 唯一投递闭包：一次 spawn_blocking，按序广播
pub fn notification_sink() -> HookSink;                     // 通知消费者（既有实现，闭包化）
pub(crate) fn deliver_notification(app: &AppHandle, source: &str, event: &HookEvent);
```

### 3. Contracts

- **分层位置是契约**（不是风格）：必须被失败策略改写的三层由引擎装在**组内、归一化层内侧**——
  tower 中间件只能改写**来自内层**的响应，装到全局外层则 `panic→500` / `timeout→408` /
  `body→413` 不经过组内归一化，fail-open 组会向 CLI 漏出 5xx（违背 B1）。
  洋葱序（外→内）：`access_log → gate(403) → concurrency(503) → [normalize → catch-panic →
  timeout(408) → body-limit(413) → routes]`。
- **`axum` 的 `.layer()` 后加者在外**（axum 文档：middleware executes bottom to top）
  —— 写反即静默失效。
- **门在并发限制之外**：未鉴权请求在门处即 403、**不占并发槽位**；403 同时在组归一化之外，
  不被 fail-open 改写（错 token 必须见 403）。
- **并发上限自写 semaphore 中间件**：tower-http **没有**并发限制层（实测 0.6.8），
  `tower::limit::ConcurrencyLimitLayer` 是 `poll_ready` 排队语义（会堆积到超时），
  与「超限立即拒绝」相反。
- **`TimeoutLayer::new` 自 0.6.7 起 deprecated 且默认 408**：必须用
  `TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, …)`（`-D warnings` 会拦旧 API）。
- **投递必须隔离（红线 3）**：`deliver_notification`（`dispatch.rs`）同步持
  `project_manager` / `notification.policy` 两把 std `Mutex`；handler 跑在 Tauri 共享 runtime
  worker 上，必须经 `AppRuntime::spawn_blocking` fire-and-forget 投递（唯一装配点 =
  `dispatch::via_blocking_pool`）。204 不依赖投递结果，响应不再含锁等待。
- **一次 `spawn_blocking`，N 个 sink**：每个消费者各开一个阻塞任务会让每条 hook 占 N 个
  worker（在途上限 16 ⇒ N 倍占用）；多个 sink 读的还是同一份事件快照，分开投递会让它们
  可能看到不同的中间状态。所以 `via_blocking_pool` 把 `Vec<HookSink>` 在**同一次**阻塞任务里
  按序跑完，顺序即 `Vec` 顺序。新增消费者的正确做法是「写一个 `HookSink` + 组合根里加一行」，
  **不是**再调一次 `spawn_blocking`，也**不是**在 `dispatch.rs` 里加分支。
- **下游消费者经组合根装配，不反向依赖**：`hooks` 只认识 `HookSink` 这个签名
  （`Arc<dyn Fn(&AppHandle, &str, &HookEvent)>`），今天的三个消费者是通知域、
  live-sessions 注册表、团队观察者（`agent::team::deliver::observe` —— 签名天然对齐，函数指针
  直接进表，没有适配层）。依赖边因此是 `组合根 → 各域`，`hooks` 可脱离任何消费方编译 ——
  它是 fail-open 的常开路径，不该因为下游域的重构而受影响。
- **token 校验唯一位置是门**：准入层（`validation`）不再持有 token、不做比较（`ct_eq` 调用点 = 1，AC7）。
- **访问日志用自写 `log` 中间件**：`tower_http::TraceLayer` 发 `tracing` 事件，本仓日志是
  `log` crate、无 subscriber → 生产静默 no-op。

### 4. Validation & Error Matrix

| 输入 | 产出 |
|---|---|
| 合法 token + 已注册 source + 合法 JSON | 204，投递 1 次 |
| token 不符 / 缺失 | 403（门产出，不经归一化） |
| 未知 source | 204 + `log::warn`，不投递 |
| 非法 JSON / 空 session_id / 缺必填 | 204，不投递 |
| body > 64KB | 引擎 413 → 组内归一 → 204 |
| 请求超时 | 408 → 组内归一 → 204 |
| handler panic | 500 → 组内归一 → 204 |
| 并发超上限 | 503（组外，shim 忽略 status） |
| **未知路径 / 方法不符** | **404 / 405 原样透出，不被归一化** |
| 裸非 HTTP 字节 / 超长头 | 400 / 431（**已记录偏差**：真实 shim 只发 fetch 生成的合法 HTTP） |

**归一化的范围是契约，不是「所有 4xx/5xx」**（2026-10-17 复审修正）：只覆盖三个**框架级异常**
（`catch-panic` 的 500 / `timeout` 的 408 / `body-limit` 的 413）。路由层自产的 404 / 405 必须透出 ——
「请求没打对」不是「我们失败了」，吞掉它会让客户端打错地址与内部 panic 在 wire 上不可区分，
且与「门在归一化之外、错 token 必须见 403」自相矛盾。

判据与层产出码共用 `engine::framework_status` 常量（**单一事实源**）：若两处各写字面量，
改超时码会静默打破归一化 —— 层产 504 而判据只认 408 → fail-open 组漏出 5xx 且无测试变红。

### 5. Tests Required

- `server::gate::tests`：凭证提取 / 恒定时间匹配 / OR 语义 / 空列表恒拒 /
  **任意畸形头零 panic**（门在组内 catch-panic 之外，panic 无人兜底）。
- `server::engine::tests`：bind loopback / 403 不被归一化 / panic、timeout、body 超限三态各验
  FailOpen 与 FailClosed / 并发 503 / **未鉴权不占槽位** / `stop()` 收敛（**必须经独立 OS 线程**：
  `block_on_shutdown` 在 runtime 线程内 panic）/
  **404 与 405 不被归一化**（`routing_errors_are_not_normalized_by_failure_policy`）/
  **归一化判据与层产出码同源**（`framework_exception_codes_are_recognized_by_the_policy`）。

  **历史教训（2026-10-17 复审）**：曾有三条 panic/timeout/未鉴权用例用 `request()`（默认 POST）
  打 `get()` 路由 → 恒 405。旧归一化判据是「所有 4xx/5xx」，405 被吞成 204，**三条用例因此假绿** ——
  panic 路径根本没被执行过。收窄判据后它们立刻转红，暴露了这个持续整个开发周期的覆盖空洞。
  教训有两条：① 用例必须断言「真的打到了目标」（`panic_path_really_reaches_the_handler` 即为此而加）；
  ② 归一化范围越宽，越容易把测试失误转成假绿。
- `tests/unit/http_gateway_test.rs`：真引擎 + 真 socket + `route_group_with` 注入 sink，
  **状态码 + 投递记录双断言**（AC2）。集成测试是独立 crate、无 `tauri::test` feature，
  构造不出 `AppHandle` —— 不得为此给 tauri 加 `test` feature。
- **真机端到端**（2026-10-17 已确认）：真实 CLI POST → 204 → 系统通知送达；
  日志 `[http] POST /hook/pi -> 204 (182µs)` 同时证明 204 不含锁等待（H4）。

### 6. Wrong vs Correct

#### Wrong

```rust
// ❌ 三层装在全局外层：panic/超时/413 不经过组内归一化，fail-open 组漏出 5xx
Router::new().merge(mount_all(groups)).layer(CatchPanicLayer::default())
    .layer(TimeoutLayer::new(d)).layer(ConcurrencyLimitLayer::new(16));

// ❌ handler 里同步投递：std Mutex 占住共享 runtime worker，前端 IPC 一起停摆
//   （`deliver_notification` 是 dispatch.rs 的 private 实现，只允许出现在 spawn_blocking 闭包内）
validate(&source, &body, |s, e| deliver_notification(&app, s, e));

// ❌ 为了测试投递给 tauri 开 test feature（污染生产依赖面）
```

#### Correct

```rust
// ✅ 组内：normalize 在最外，三层在它内侧
group.router
    .layer(RequestBodyLimitLayer::new(max_bytes))
    .layer(TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, timeout))
    .layer(CatchPanicLayer::custom(panic_response))
    .layer(FailurePolicyLayer::new(name, policy));

// ✅ handler 只调注入的闭包；生产闭包走阻塞池
route_group_with(move |source, envelope| {
    let source = source.to_owned();
    runtime.spawn_blocking(move || deliver_notification(&app, &source, envelope));
})

// ✅ 测试缝注入记录型 sink，走真引擎真 socket
route_group_with(move |s, e| recorded.lock().unwrap().push((s.to_owned(), e)));
```

---

## 场景：**自供源**（`shapes` 为空 —— 收上报，但不提供安装腿）

> 任务源：`10-16-notify-dsh`（2026-10-27）。

### 1. Scope / Trigger

- **Trigger**：要接入的 CLI **自己就有进程内插件**能上报，Neeko 既不该也不需要往它的用户目录
  写文件。DSH 是第一个：上报由 `packages/dsh-neeko`（DSH 自己的 cordis 插件）完成。
- **Scope**：`agent/hooks/targets/data.rs`（数据行）、`agent/hooks/install/status.rs`
  （`self_supplied` 字段）、`src/features/settings/components/CliHooksSection.tsx`（隐藏开关行）。

### 2. Contracts

`HOOK_TARGETS` 同时驱动**两件不同的事**，这是本形态存在的全部理由：

| 用途 | 需要的条件 |
| --- | --- |
| `/hook/{source}` 的**接收白名单**（`ingest/validation.rs::hook_source`） | 只要在表里 |
| 设置页「Neeko 能装哪些 CLI」+ `apply_selection` 安装遍历 | `shapes` 非空 |

**自供源 = `shapes: &[]` + `dir: || None`**，表达「接收上报，但不安装、不展示开关」。

- 若把 DSH 建模成「有 shapes 但 dir 恒 None」：设置页的 `hookStatus.map` **无条件渲染**，
  会多出一行「dsh — not installed」+ 拨动无效果的开关 —— 正是本任务要避免的「看起来有、实际没有」。
- 若不把 DSH 放进 `HOOK_TARGETS`：`/hook/dsh` 返回 **204 但事件被静默丢弃**
  （`hook_source` 的 fail-open 出口），表现为「装了但没通知」。

### 3. `self_supplied` 不是 `path.is_empty()`

`HookInstallStatus::self_supplied` 是**显式字段**。UI 判据必须是它，不能是 `path === ''`：

| 情况 | `path` | `self_supplied` | 应否展示开关 |
| --- | --- | --- | --- |
| 自供源（dsh） | `""` | `true` | **否**（装了也没用） |
| 正常 CLI，目录定位不到（本机没装 pi） | `""` | `false` | **是**（用户可能要装它） |

把两者压进一个字段 = 「未初始化的 pi」从列表里消失，用户再也装不上。

### 3b. 收敛路径必须显式跳过自供源（不只是「不展示」）

`apply_selection_over` 的 `dir_of(target) == None` 分支返回
`Failed("cannot locate user config directory")`。自供源的 `dir()` 恒 `None` ——
若只在 UI 上过滤而忘了收敛腿，每次开机都会记一条 `dsh:Failed`，让开机日志谎报
「改了什么」（`boot::reconcile` 的 `changed` 过滤器**包含 `Failed`**）。

**代价面**：设置页在 `getCliHookStatus()` 失败（回 `[]`）时 `enabledSourcesFor` 返回
`null`，Rust 侧谓词退化成 `|_| true` → 自供源走 `dir_of` None → `Failed` →
前端弹 **error** toast。用户看到的是「CLI hooks 失败了」，而什么都没失败。

护栏：`install/selection.rs::self_supplied_targets_produce_no_outcome`
（两个 `master` 取值各断言一次；变异验证：删掉 filter 立刻红）。

### 4. Tests Required

- `targets/tests.rs::self_supplied_sources_are_not_installable` —— 自供源清单的**唯一登记处**
  （新增自供源必须同步改这条断言，否则说明有人漏填 `shapes`）。
- `targets/tests.rs::self_supplied_sources_are_still_accepted_by_ingest`
- `targets/tests.rs::self_supplied_sources_have_no_directory`
- `tests/unit/http_gateway_test.rs::dsh_source_is_accepted_by_ingest` —— **断言「投递了」**
  而非「204」（204 假绿灯是本形态的主要陷阱）。反证：删掉 `dsh` 行必红。
- `CliHooksSection.test.tsx::installableHookRows` —— 含反证钉子
  「`path === ''` 的正常 CLI 不得被过滤」。
- `templates/tests.rs::embedded_templates_keep_contract_anchors` 必须**跳过**空 shapes
  （自供源没有 Neeko 嵌入的模板）。
- `install/selection.rs::self_supplied_targets_produce_no_outcome` —— 收敛回执里不得出现
  自供源，**尤其不得是 `Failed`**（见 §3b）。

### 4b. 上报端住在 CLI 自己的包里时，跨栈契约仍需护栏

自供源的上报代码不在 `agent/hooks/templates/`，而在 `packages/dsh-neeko/src/notify-*.ts`
（`packages/` 不纳入根门禁）。于是**没有任何测试把两侧的字符串绑在一起** ——
改 Rust 的 `ENV_KEY_PORT` / `TOKEN_HEADER` / `event_keys` 或 `/hook/{source}` 路由段，
包侧静默断裂，两侧测试各自全绿。

护栏：`packages/dsh-neeko/tests/notify-contract.spec.ts`（5 条）**读 Rust 源码取常量**
再断言本包行为。已做变异验证（改路由段 / 改 token 头 / 改 event_key 各变红一条）。

判据与红线 5 同源：名字只允许来自单一源、改一端必须红。红线字面只覆盖 Tauri
Event 名，此处把同一判据用在 hook wire 契约上。

### 5. Wrong vs Correct

#### Wrong

```rust
// ❌ 忘了加白名单 → 204 但事件被丢弃（Step 0 P6b 实测形态）
// ❌ 或者：有 shapes 但 dir 恒 None → 设置页多一行死开关
HookTarget { source: "dsh", dir: || None, shapes: &[InstallShape::Standalone] }
```

```ts
// ❌ 用 path 空判自供源 → 把「本机没装 pi」也过滤掉
rows.filter((r) => r.path !== '')
```

#### Correct

```rust
// ✅ 空 shapes = 自供源（唯一标记，由 targets/tests.rs 登记）
HookTarget { source: "dsh", dir: || None, shapes: &[] }
```

```ts
// ✅ 显式字段
rows.filter((r) => !r.selfSupplied)
```

## 消费者投影文件的位置（例外：团队观察者）

`ingest/mod.rs` 的既定约定是「新增消费者时读 `HookEvent`，**自己写一个投影文件**」，
暗示投影落在 `agent/hooks/ingest/` 下。

**已知例外**：Agent Team 的观察者（`agent/team/observe.rs`）**故意放在消费方域内**，不在 `ingest/`。

判据是依赖方向：

| 放法 | 依赖边 | 后果 |
| --- | --- | --- |
| 放 `ingest/team.rs`（照文档） | `hooks → team` | hooks 是 **fail-open 常开路径**（承载 8 个 CLI 上报、与用户终端里的 agent 生死相关），认识团队域后，团队域的任何编译错误/语义变更都会波及上报链路 |
| 放 `team/observe.rs`（现状） | `team → hooks` | hooks 保持对消费方无知；团队域整体可删而不影响上报 |

所以判据不是「投影文件放生产者还是消费者」，而是「**让谁依赖谁**」。
新增消费者时按此判定；若你选择把投影放进 `ingest/`，必须在同一 diff 里说明为什么它值得
让 hooks 依赖你的域。

## 6. 两个布尔：`cli_hooks`（同意了吗）vs `cli_hooks_prompted`（问过没有）（2026-11-30）

只有一个布尔时，「用户拒绝过」与「从没问过」是同一种状态，于是二选一：

- 每次进入相关界面都再问一遍（骚扰）；
- 干脆不问（这条能力永远不可发现）。

`cli_hooks_prompted` 补上第二维。两条纪律：

| 字段 | 语义 | 参与 `effective()` | 默认 |
| --- | --- | --- | --- |
| `cli_hooks` | 用户**同意**了吗（权限） | ✅ | `false` |
| `cli_hooks_prompted` | 我们**问过**了吗（交互历史） | ❌ | `false` |

- 老配置无 `cli_hooks_prompted` ⇒ serde `default` 补 `false` ⇒ 会被问一次。补 `true` 等于
  假装问过，那正是「用户从不知道有这条能力」的成因。
- **默认值不变**：`cli_hooks` 仍 `false`。问过 ≠ 同意；同意仍然要求用户显式点一下。
- 判据：`settings_serializes_with_camel_case_keys`（两个键都在 wire 上）+
  `a_config_without_the_prompted_key_is_treated_as_never_asked`（补 false 且归一化不动它）。

### 6.1 入口归位：它属于 Agents，不属于 Notifications

主开关住在 `NotificationSettings` 是因为它**最早的用户是通知**，但它决定的是「Neeko 能不能
读到 agent 的状态 / 标题 / 恢复入口」—— 与「系统横幅要不要弹」是两件事。设置面已移到
Settings → Agents（`AgentHooksSettingsSection`），数据面仍是同一个字段：本组件只是换入口，
**不复制权限事实**。

写入必须**在全局门内先读现值再合并**（`runConfigWrite` + `getNotificationSettings`）：
`saveNotificationSettings` 是整份 load-modify-save，拿挂载快照当基线会把别的面板期间改过的
键吃掉，且没有任何报错。判据：
`merges onto the value read inside the write gate, not the mount snapshot`。

## 7. 会话身份 env 的默认清洗与边界授权（2026-12-18，任务 `12-18-neeko-session-id-env-leak`）

`NEEKO_SESSION_ID`（以及 `NEEKO_PROJECT_ID` / `NEEKO_TEAM_*` 同族键）是 hook **精确归因**
的凭据，但环境变量沿进程树无条件继承、不表达作用域：Neeko 应用若从某个 Neeko 终端
（如 dev 的 `pnpm tauri dev` 任务终端）启动，会继承该终端的身份；它再拉起 chat agent
子进程时会继续传递 —— pi 扩展据此把别的项目 agent-chat 的标题/状态写回启动终端行。

两条不变量（**默认无菌 + 边界授权**）：

1. **默认无菌**：任何由应用发起的子进程 spawn 的继承环境里都不得含 Neeko 身份键。
   键名唯一键表 = `common::identity_env`（`NEEKO_SESSION_ID` / `NEEKO_PROJECT_ID` /
   `NEEKO_TEAM_{ID,MEMBER_ID,SHARE_DIR,TOKEN}`；`AMBIENT_KEYS` 是唯一清单）。
   - 统一执行层 `LocalExecutor::spawn_with` / `spawn_detached` 与 `WslExecutor::spawn_login_script`：
     创建 `Command` 后先对 `AMBIENT_KEYS` 逐个 `env_remove`，**再**应用调用方显式 env；
   - PTY `terminal/manager.rs`（local / WSL 宿主）：`CommandBuilder` 先 `env_remove` 同一清单；
   - **禁止**应用启动时 `std::env::set_var/remove_var` 做全局清理（线程不安全，违背
     `common/executor/env_defaults.rs` 的否决）。
2. **边界授权**：只有专属某一会话的进程子树根才写入会话身份，且写入优先级最高
   （覆盖用户 env / 调用方 `extra_env`）：
   - PTY：local / WSL / SSH 同样 `NEEKO_SESSION_ID = 该终端 id`（local 在清洗 → `extra_env`
     → 最后写身份；团队成员 `extra_env` 照常生效）；WSL/SSH 仍由 shell `export` 注入；
   - 每会话独占 chat 进程（`pi_rpc` / `acp` / `deepseek`）：统一经
     `agent::chat::adapter::chat_process_env(ctx, base)` 合成 env —— 用户 base env 先剥掉全部
     `AMBIENT_KEYS`（用户不能伪造归属），最后写 `NEEKO_SESSION_ID = ctx.session_id`；
     会话外查询 spawn 不带身份；
   - `opencode serve` 是 `OnceCell` 进程级共享单例、服务全部会话：**不写**任何单会话 id
     （单会话身份对多会话进程是错误事实），依赖默认清洗即可。

2026-12-18 之前 `live_sessions::SESSION_ID_ENV` 与 `agent::team::identity::env::TEAM_*`
是各自独立的字面量；现均 re-export 自 `common::identity_env`，路径不变、字面量只剩一处。
`NEEKO_PROJECT_ID` 当前无生产者（模板仍读取）—— 本任务只把它纳入清洗清单，是否注入或
从模板删除另立任务决策。

## 场景：opencode 2.x 多 tab 语义事件与 `--standalone` 归属（2026-12，任务 `12-21-opencode-multi-tab-live-sessions`）

### 1. Scope / Trigger

- **Trigger**：opencode 2.x TUI 支持同进程多 session tab；默认 TUI 连接后台共享 service
  （`opencode serve --service`），插件跑在 service 进程里读不到 PTY 注入的 `NEEKO_SESSION_ID`
  ⇒ 上报缺 hint 被 `wiring::hooks::attributed_session` 丢弃（侧栏无标题、不出行、不聚合）。
  同时需要新语义事件驱动 tab 聚合（当前 tab / 重命名 / 删除）。
- **Scope**：`agent/hooks/ingest/event.rs`（语义键常量）、
  `agent/hooks/templates/neeko-opencode-status-v2.js`（模板）、
  `agent/probing.rs`（help 门控探测）、`agent/manager.rs`（探测缓存 + 注入）、
  `agent/commands.rs` 与 `app/boot.rs`（预热/读取前确保探测）、
  `live_sessions/wiring/hooks.rs`（tab 路由与目标 tab 标题判据）、
  `live_sessions/registry.rs`（`report_tab_event` / `report_authoritative_tab`）。
- **已知限制**：手敲不带 `--standalone` 的 `opencode` 仍连共享 service、无 PTY env，不会误绑
  （`hints.neeko_session_id=null` 被丢弃），但也不会出现在侧栏；用户可手敲 `opencode --standalone`
  自行获得归属。

### 2. Signatures

```rust
// ingest/event.rs —— 语义键唯一来源（模板与之同名）
pub const EVENT_TURN_STARTED: &str = "turn_started";
pub const EVENT_SESSION_VIEWED: &str = "session_viewed";
pub const EVENT_SESSION_RENAMED: &str = "session_renamed";
pub const EVENT_SESSION_DELETED: &str = "session_deleted";

// agent/probing.rs —— help 门控数据表（通用逻辑不认 agent id）
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
pub const HELP_GATED_FLAGS: &[HelpGatedFlags] = &[HelpGatedFlags {
    agent_id: "opencode",
    probe_args: &["--help"],
    flags: &["--standalone"],
}];
pub fn probe_requests(agents: &[AgentConfig]) -> Vec<ProbeRequest>;
pub async fn probe_with<F, Fut>(requests: Vec<ProbeRequest>, probe: F) -> ProbeResults;
pub async fn run_help_probe(request: ProbeRequest) -> Option<String>;
pub fn apply_probe_results(config: &mut AgentConfig, results: &ProbeResults);
pub fn spec_for(agent_id: &str) -> Option<&'static HelpGatedFlags>;  // 唯一查表点

// agent/probing.rs —— 进程级缓存（探测主题自己的生命周期；manager 只持有 Arc）
pub struct FlagProbeCache { /* OnceCell<ProbeResults> */ }
impl FlagProbeCache {
    pub async fn ensure<F, Fut>(&self, requests: Vec<ProbeRequest>, probe: F) -> &ProbeResults;
    pub fn get(&self) -> Option<&ProbeResults>;
}

// agent/manager.rs —— 一次探测、缓存、注入 args + interactive_prompt_args 首位（幂等）
impl AgentManager {
    pub async fn ensure_probed_flags(manager: &std::sync::Mutex<Self>) -> Result<(), AppError>;
    pub async fn ensure_probed_flags_with<F, Fut>(&mut self, probe: F);
}
```

### 3. Contracts

**模板契约（`neeko-opencode-status-v2.js`，V2 loader `{ id, setup }` + `ctx.event.subscribe`）**：

| opencode 事件 | 上报 `event` | 关键字段与处理 |
| --- | --- | --- |
| `session.execution.started` | `turn_started` | `data` 可能只有 `{sessionID}`；经 `resolveSessionMeta` 回查目录/标题 |
| `session.execution.succeeded` | `turn_completed` | 保持既有完成语义；失败/中断不上报 |
| `session.viewed` | `session_viewed` | `data` 仅 `{sessionID, idle}` **无 title**；`resolveSessionMeta` 回查 `sessionTitles` / `sessionField(ctx,id,"title")`，缺省为 `null` |
| `session.renamed` | `session_renamed` | `data` `{sessionID, title}`；先 `trackSession` 再 `post` |
| `session.deleted` | `session_deleted` | `data` `{sessionID}`；先本地清理 `sessionDirs` / `sessionTitles` 再 `post`（`sessionDirs.delete` 保留） |
| `session.created` | （不上报） | 兼容 2.1.4 `sessionID` + `location.directory`，写入 `sessionDirs` / `sessionTitles` |
| `permission.asked` | `approval_requested` | 保持既有权限门上报 |

- 语义键**不进通知词表**（`agent::chat::notify::event_keys` 不收录 `turn_started` / `session_*`）：只驱动
  行状态与标题，不弹系统通知（`notify::classify` 对未知键返回 `None`）。
- fail-open 三件套不变：`REPORT_TIMEOUT_MS = 800` + `AbortSignal.timeout`、`Promise.allSettled`
  fan-out 逐坐标 `try/catch`、订阅处理器 `try/catch` 吞掉全部异常；未知事件忽略；Neeko 未运行
  （坐标缺失）静默；关闭 tab（`Ctrl+X W`）无事件不主动清理。
- 坐标读取保持 §1–§3 多实例契约（目录扫描 + 单文件覆盖 `NEEKO_AGENT_HOOK_ENDPOINT`）。

**`--standalone` 归属（路径 A）**：

- `HELP_GATED_FLAGS` 是唯一数据表：探测 `opencode --help` 输出含完整 flag token `--standalone`
  （两侧为空白/括号/逗号/引号等分隔符）时才把 `--standalone` 插入该 agent 的 `args` 与
  `interactive_prompt_args` 首位（幂等，不重复插入、不改其他 agent）。
- 探测走 `agent::probing::run_help_probe` → `core::exec::collect`（红线 1；不拼 shell、不阻塞）；
  spawn 失败 / 非零退出 / 空输出 / 2s 超时一律视为「不支持」，不报错、不注入
  （R8 旧版 opencode 退化）。
- 探测结果用 `probing::FlagProbeCache`（`Arc<OnceCell<ProbeResults>>`）缓存（进程级一次）；
  不落盘（升级 opencode 后重启即重新探测）。`FlagProbeCache` 从 `AgentManager` 分出来：
  manager 的职责是**配置注册表**，探测缓存是探测主题自己的生命周期。
  多个请求**并发**执行、各自计时（`futures::future::join_all`）—— N 个 agent 的总耗时是
  max(单次预算) 而不是 N 倍；新增 agent 不改变启动预算（`probes_run_concurrently_not_sequentially`）。
  `app/boot.rs` 后台 `spawn` 预热，`list_agents` / `get_agent` 首次读快照前 `await`
  `ensure_probed_flags`（失败只记日志，不阻塞命令返回）。
- 事实依据（真机，2.1.4）：`opencode --standalone` 的 TUI 拉起私有
  `opencode serve --stdio --port 0` 子进程并继承 PTY env ⇒ 插件读到 `NEEKO_SESSION_ID` /
  `NEEKO_PROJECT_ID` ⇒ 模板上报 `hints.neeko_session_id` 有值 ⇒ `attributed_session` 精确归属。

### 4. Validation & Error Matrix

| 场景 | 预期 |
| --- | --- |
| opencode `--help` 含 `--standalone` | 探测结果含该 flag；args / interactive_prompt_args 首位注入一次（重复应用幂等） |
| 旧版 opencode help 无 `--standalone` | 不注入、不报错；原参数不变 |
| 探测 spawn 失败 / 非零退出 / 空输出 / 超时 | 视作不支持；不注入、不阻塞（后续读取用同一缓存） |
| `list_agents` / `get_agent` 首次调用 | 先确保探测完成再返回快照 |
| 模板坐标缺失 / 死端口 / 超时 | 静默 / 跳过 / 800ms 中止；CLI 与会话不受影响 |
| 上报缺 `hints.neeko_session_id`（PtyInherited 来源） | `attributed_session` 返回 `None` 丢弃（不按 cwd 猜） |
| 上报缺 `hints.neeko_session_id`（`SharedDaemon` 来源，如 Codex） | 先按 native id 精确匹配存活行；否则同 `(agent_id, cwd)` 未绑定存活终端中唯一 / `last_input_seq` 唯一最大者绑定，歧义丢弃 |
| `session.viewed` 无 title | 上报 `title: null`；服务端不覆盖已有标题、不查缓存 |
| `session.renamed` 后台 tab | 只更新目标 tab 标题，不抢 active / 行标题 |

### 5. Good / Base / Bad Cases

- **Good**：真实 opencode 2.1.4 `--standalone` + 实际模板：收到 `turn_started` / `session_viewed` /
  `session_renamed`（手动改名 `ManualTitle`）/ 两条 `session_deleted`，全部带
  `hints.neeko_session_id` 且 token 校验通过（任务 `acceptance.md` + `research/acceptance-assets/posts.jsonl`）。
- **Base**：旧版 opencode 不支持 `--standalone` → 不注入；无新事件时保持既有单会话 hook 行为。
- **Bad**：对手敲 `opencode` 用 cwd 反查归属（同 cwd 多终端串台）；把新语义键加入通知词表；
  在 help 文本里做子串匹配（`--standalone-x` 误判）；每次读配置都 spawn `--help`。

### 6. Tests Required

- `agent::hooks::templates`（17 passed）：`opencode_v2_template_keep_contract_anchors`（V2 形状与
  fail-open/坐标锚点）、`opencode_v2_template_reports_tab_lifecycle_events`（分支体内的
  `turn_started` / `session_viewed` / `session_renamed` / `session_deleted` 上报、`sessionDirs.delete`、
  800ms 超时 + `AbortSignal.timeout` + `Promise.allSettled` + try/catch）、`opencode_v1_template_stays_frozen`。
- `agent::builtin`（16 passed）与 `agent::probing`：`help_gated_flags_reference_builtin_agents_and_non_empty_probe`
  等（数据表契约：内置 agent id、长参数形态、探测参数非空）。
- `agent::manager`（46 passed）：`probed_flags_inject_standalone_into_opencode_args_and_interactive_prompt_args`、
  `probed_flags_are_not_injected_for_legacy_opencode`、`failed_or_empty_probe_output_degrades_without_injection`、
  `ensure_probed_flags_with_probes_only_once_per_manager`、
  `applying_probed_flags_is_idempotent_and_preserves_existing_args` 等。
- `live_sessions::wiring::hooks`（36 passed）与 `live_sessions::registry`（全量 `live_sessions` 266 passed）：
  见 `live-sessions-state.md` §15 / `session-title-domain.md` §8 的测试锚点。
- 真机验收：`acceptance.md`（隔离环境、7 条采集 POST、fail-open 死端点验证）。

### 7. 发布 / 回滚注意

- **模板（T2）与后端 tab 路由（T4）必须同版本合入/回滚**：旧后端 + 新模板时，未知键
  `session_viewed` / `session_renamed` / `session_deleted` 会被旧后端按信息事件处理，可能把
  `session_renamed` 直接升格行级标题导致串台；已安装到用户机的新模板需经 hook writers / 设置页
  重装恢复旧模板。
- **T3（`--standalone` 探测注入）可独立回滚**：回退探测/注入只恢复原启动命令；不影响多 tab
  聚合（无归属时新事件仍被丢弃，退化为既有行为）。


---

## 场景：无会话翻译的 hook 静音（`NEEKO_HOOK_SILENT` + 服务端闸门，2026-12-24）

### 1. Scope / Trigger

- **Trigger**：注释翻译改为无会话一次性执行后，headless 进程若触发 CLI hook（或 OpenCode 共享
  serve 会话发 `permission.asked` / `turn_completed`），会按 cwd 归因成外部会话并弹系统通知。
- **Scope**：`common/identity_env.rs`、`agent/hooks/templates/*`、
  `agent/hooks/ingest/dispatch.rs::via_blocking_pool`、`agent/chat/translation/mute.rs`。

### 2. Signatures

```rust
// common/identity_env.rs
pub const NEEKO_HOOK_SILENT: &str = "NEEKO_HOOK_SILENT"; // 语义 "1" = 静音；在 AMBIENT_KEYS 中

// agent/chat/translation/mute.rs
pub(crate) fn mute_native_session(id: &str);          // 有界 FIFO（2048）
pub(crate) fn is_suppressed_hook(event: &HookEvent) -> bool; // tr_ 前缀 || 静音 native id
```

### 3. Contracts

1. **默认清洗 + 显式注入**：`AMBIENT_KEYS` 先剥离 `NEEKO_HOOK_SILENT`，只有 headless 翻译 spawn
   显式写 `=1`；普通会话不得携带它。
2. **模板源头早退**：5 个模板（`neeko-report.mjs`、`neeko-pi-status.ts`、`neeko-omp-status.ts`、
   `neeko-opencode-status.js`、`neeko-opencode-status-v2.js`）在 HTTP 出口顶部检查
   `process.env.NEEKO_HOOK_SILENT === "1"` 直接返回；`neeko-report.mjs` 在读 stdin 前返回；
   pi/omp 的 `post` 与 `syncSessionName` **两处**都有守卫。
3. **服务端兜底（`via_blocking_pool`）**：闭包在 `runtime.spawn_blocking` 之前调用
   `is_suppressed_hook(&event)` 丢弃事件 —— 一处拦截同时挡住通知与 live-sessions；不改变
   折 `204` fail-open 语义（零副作用返回）。
4. `tr_` 判据只看 `hints.neeko_session_id` 的**前缀**（中部出现 `tr_` 不得误杀普通会话）。

### 4. Tests Required

- `identity_env::tests::ambient_keys_cover_every_identity_key`（计数 7 + 遍历含 `NEEKO_HOOK_SILENT`）。
- `templates::tests::every_hook_template_guards_silent_env_at_http_egress`（5 模板 + pi/omp 双出口）。
- `translation::mute::tests`：FIFO 上限淘汰、FIFO 幂等、前缀判据、生产闸门 `is_suppressed_hook`、
  静音 native session 命中/未命中。

## 场景：Codex 共享 daemon hook 的归属兜底与标题即时观测（2026-12-28，任务 `12-28-live-session-title-observation-callback`）

- **事实**：Codex TUI 只是共享 `codex app-server --managed-daemon` 的客户端；`notify` 与
  `hooks.json` 命令由 daemon 拉起，daemon 启动早于 Neeko 时没有 PTY 注入的
  `NEEKO_SESSION_ID`。旧契约「无 hint 一律丢弃」使 Codex live 行永远停留在占位标题。
- **数据字段**：`AgentDescriptor.hook_process_env: HookProcessEnv::{PtyInherited, SharedDaemon}`；
  只有 `SharedDaemon` 来源（当前 Codex）启用兜底。`descriptor_by_hook_source` 是 source→行唯一查找。
- **绑定顺序**（`Registry::resolve_hook_session`）：
  1. 同 `agent_id` 且 `native_session_id`（或 tabs key）相等且 `!line_has_ended` 的条目 → 精确命中（不要求 cwd 存在）；
  2. 否则要求非空 `cwd`，筛选 `kind=Terminal`、同 agent、同 cwd、`!line_has_ended`、`native_session_id=None` 的存活条目：
     唯一直接返回；多个按 `last_input_seq`（`report_terminal_input` 对未结束行递增，内存态、不落盘、不 bump）
     取非零唯一最大；无输入记录或并列最大 → `None`，绝不任意选。
  3. 绑定后照常走 `record_native_session_id`（权威事件）与既有标题/状态写入；后续事件按 native id 精确路由。
- **pi / OMP 即时标题**：模板 `before_agent_start` 按 `event.prompt` 缓存首条主题（不按 `messageType` 过滤：
  pi 仅 user 变体带 `prompt`，OMP 载荷无 `messageType` 字段；上界 `MAX_CACHED_TOPICS` 与 `topicOf` 同口径），
  `agent_start` 的 `turn_started` 携带 `topicOf(ctx)`；新增 `session_info_changed` 监听，非子会话有 name 时发
  `title_changed`（`EVENT_TITLE_CHANGED`，信息事件，不改状态且不置 `has_user_input`）。
  `session_start` 发 `session_started`（`EVENT_SESSION_STARTED`，带当前 `sessionIdOf(ctx)` 与 `topicOf(ctx)`）：
  后端只做 native id 改绑 + 标题回落/命名，**不**置 `has_user_input`、**不**记状态观察 —— 让 `/new`
  立刻同步侧栏与恢复目标，而不是等下一轮（见 `live-sessions-state.md` §13）。
- **Claude 兼容四源（claude / codebuddy / qoder / codex hooks.json）**：`CLAUDE_COMPAT_ENTRIES`
  新增 `SessionStart → session_started`（`matcher: None`，规范里省略即全 `source`）：shim 的通用字段链已从
  `session_id` 取会话身份，无需新增 per-CLI 知识；codex 的 `notify` 仍只在首轮完成时改绑，
  `SessionStart` 走已信任的 hooks.json 面时才是即时的（新条目需用户在 Codex TUI 确认一次）。
- **测试锚点**：`hooks::tests::codex_daemon_hook_without_hint_binds_unique_live_terminal_by_cwd`、
  `codex_daemon_hook_ambiguous_without_recent_input_is_dropped`、
  `codex_daemon_hook_uses_most_recent_input_when_ambiguous`、
  `codex_daemon_hook_exact_native_match_does_not_require_cwd`、`title_changed_updates_title_without_user_input_or_state_change`、
  `pty_inherited_agent_without_hint_is_still_dropped`；
  `registry::tests::resolve_hook_session_*`、`descriptor::tests::codex_hooks_run_in_the_shared_daemon_environment`；
  `templates::tests::pi_template_observes_title_on_start_and_session_info_change`、
  `templates::tests::pi_and_omp_report_session_started_on_session_start`；
  `wiring::hooks::tests::session_started_rebinds_the_row_immediately`、
  `wiring::hooks::tests::session_started_on_a_fresh_row_records_identity_without_engaging`。
