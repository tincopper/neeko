# 设计：名字的反向通道（Neeko → CLI）是 push 的对偶

## 1. 为什么不能沿用现有 POST 的返回值

`POST /hook/{source}` 的契约是「恒定 204」（`ingest/handlers.rs` 模块头 + `validation` 的
单一出站状态）。要让响应携带「该把这个会话叫什么」，就得让 handler 拿到一个**业务返回值**，
而投递链是 `HookSink = Arc<dyn Fn(&AppHandle, &str, &HookEvent)>` 的多消费者广播（通知 / 团队 /
live_sessions 三路并行）。给它加返回值等于让 **ingest 认识 live_sessions**，把「谁知道谁」
反过来。

```
推送（现有）：CLI ──POST event──▶ ingest ──broadcast──▶ 通知 / 团队 / live_sessions
拉取（新增）：CLI ──GET name────▶ ingest ──resolver(app,sid)──▶ live_sessions（组合根注入）
```

于是 `agent::hooks` 只多一条**抽象**（`NameResolver`），具体实现落在 `live_sessions` 自己的
wiring 里 —— 与 `sink()` 完全对称：push 侧由各域提供 `HookSink`，pull 侧由各域提供 `NameResolver`。

## 2. 契约

```
GET /hook/{source}/session-name?session=<neeko_session_id>
  header: x-neeko-agent-hook-token: <该实例 token>      ← 既有鉴权门（组级，自动生效）
  200 {"name": "用户手改的名字"}                        ← 仅当该行 title_source == User
  200 {"name": null}                                   ← 其余一切（无标题 / 未知会话 / 自动来源）
```

- **永远 200 + JSON**（含 `null`），不是 204：模板需要区分「没有名字」与「端点不存在」；
  组策略仍是 fail-open，框架级异常（panic / 超时）由引擎归一化为 204，模板对两者都静默。
- `session` 缺省 / 空白 ⇒ `{"name": null}`（不做 400：这是旁路通道，错误信号没有消费者）。
- 路由挂在**同一个 Router** 上 ⇒ 与上报共用 `AuthGate`、超时、并发与 panic 兜底，
  零新增服务端配置。

## 3. 判据落在哪（三个方面各一处）

| # | 判据 | 落点 |
| --- | --- | --- |
| C1 | 只有 `User` 来源可以写回 | `live_sessions::wiring::hooks::cli_session_name`（唯一实现） |
| C2 | 没有 CLI 能力就什么都不做 | 模板的能力检测（`typeof pi.setSessionName === "function"`） |
| C3 | 名字不重复设置 | 模板侧 `getSessionName() !== name`（幂等，无 ack） |

C1 是横跨读写的**同一条语义**：`User` 是唯一「用户明确要求这行叫什么」的来源（与 12-02 的
`survives_conversation_switch` 同源）。所以它写在 live_sessions 侧，而不是在模板里判 ——
模板拿不到来源，也不该猜（服务端猜来源曾经让任意字节流伪装成 provider title）。

## 4. 模板侧（pi / omp）

```
agent_start（回合开始） ─┐
agent_settled/agent_end ─┼─▶ syncSessionName()
session_start ──────────┘        │
                                 ├─ 能力检测：无 pi.setSessionName ⇒ return
                                 ├─ 同 submit 的坐标发现（coords()）+ token
                                 ├─ GET /hook/pi/session-name?session=$NEEKO_SESSION_ID
                                 ├─ name 为空 ⇒ return；== getSessionName() ⇒ return
                                 └─ pi.setSessionName(name)（唯一写点）
```

为什么是这三个时刻：**回合边界**是唯一"不打扰用户"的窗口（模型正在生成时改名会让 pi 的
session_info 变更与输出交错）。`session_start` 覆盖 `/new` / resume 之后的第一帧。
`tool_call` / `ui_prompt_start` 刻意不接 —— 它们每回合可能触发几十次，而改名是低频事件。

代价（写进 PRD 的 R5）：改名在**下一次回合开始**才在 pi 里可见。要更快只能轮询（给 CLI 进程
加后台定时器）或 PTY 注入，两者都被显式否决。

**为什么 omp 必须同批**：两个模板同 API、同形状，缺一条腿时症状是「pi 能用、omp 静默不生效」，
而模板是 `include_str!` 内嵌的独立文件，两者互不代偿。

## 5. 组合根接线

```rust
// live_sessions/wiring/hooks.rs（本域自己知道怎么从注册表读名字）
pub(crate) fn cli_session_name(app: &AppHandle, session_id: &str) -> Option<String>;

// agent/hooks/ingest/handlers.rs（只认识抽象）
pub type NameResolver = dyn Fn(&AppHandle, &str) -> Option<String> + Send + Sync;

// app/boot.rs（唯一装配点，与 sinks 并列）
let resolver: Arc<NameResolver> = Arc::new(crate::live_sessions::wiring::hooks::cli_session_name);
```

`route_group` / `boot::boot` 各多一个参数；测试用 `route_group_with(deliver, resolver)` 注入
固定值（既有测试缝不变形）。

## 6. 测试锚点

Rust（`handlers.rs` / `wiring/hooks.rs`，真 socket 的集成用例沿用 `route_group_with`）：

| 用例 | 钉住 |
| --- | --- |
| `session_name_returns_the_user_title` | 正常路径 + JSON 形状 |
| `session_name_is_null_for_automatic_titles` | C1（变异：去掉 source 判据必红） |
| `session_name_is_null_for_unknown_or_missing_session` | 未知 / 缺参数都静默 |
| `session_name_requires_the_hook_token` | 复用鉴权门（无 token 被拒） |
| `cli_session_name_reads_only_user_titles` | 解析器本身（纯函数侧，覆盖四个来源） |

模板（`templates/tests.rs`，锚点判据沿用 `handler_body` + 剔行注释）：

| 用例 | 钉住 |
| --- | --- |
| `pi_template_writes_the_user_name_back_to_the_cli` | 端点路径锚点 + `pi.setSessionName` + 能力检测 + 落在 `agent_start` handler 体内 |
| `omp_template_writes_the_user_name_back_to_the_cli` | 同上，独立腿（互不代偿） |

运行时行为（Node harness 属人工/脚本）：改名后第二次回合 → `getSessionName()` 变化；
无该 API ⇒ 零调用且上报照常。

## 7. 风险

| 风险 | 处置 |
| --- | --- |
| 写回触发 `session_info_changed` → `topicOf` 回传 Native 标题 | 无回环：`Native < User`，`upgrade_title` 拒绝同级以下覆盖；且同一文本不会触发二次写回（C3） |
| 写回在 CLI 忙碌时阻塞 | `pi.setSessionName` 是同步内存 + 落盘操作，与 `getSessionName` 同域；GET 走 800ms 超时，与既有上报同一预算 |
| 多实例 Neeko 同时有会话 | 坐标 fan-out：逐个问，取第一个给出名字的实例（与上报 fan-out 同语义）；名字不同说明两个实例对同一行的改名不一致，后到者胜（不做仲裁：单机双实例场景本就罕见） |
| 端点被非 pi 模板使用 | 它们调不到（`neeko-report.mjs` 不做这个 GET），端点留着也无害 |
