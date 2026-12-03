# 实施计划

## 0. 准备

- [x] `python3 ./.trellis/scripts/task.py start .trellis/tasks/12-02-cli-session-rename-writeback`
- [x] 读 `src-tauri/AGENTS.md`（红线 5/6/8 相关：Event 常量、命令层极薄、路径校验不适用但鉴权相关）
      与 `.trellis/spec/backend/agent-hooks-domain.md`、`live-sessions-state.md`

## 1. 名字解析器（C1，纯逻辑）

- [x] `live_sessions/wiring/hooks.rs` 新增 `pub(crate) fn cli_session_name(app: &AppHandle, session_id: &str) -> Option<String>`：
      取 `app.state::<AppStateWrapper>().live_sessions.entry(session_id)`，
      `title_source == User && !title.is_empty()` ⇒ `Some(title)`，否则 `None`
- [x] 单测（不需要 AppHandle 的纯判定抽成 `fn writable_cli_name(entry: &SessionEntry) -> Option<String>`）：
      四个来源各一条，`User` 放行、其余判负；空白标题判负

## 2. 端点（router + resolver 注入）

- [x] `ingest/handlers.rs`：`NameResolver = dyn Fn(&AppHandle, &str) -> Option<String> + Send + Sync`
- [x] `HookState` 增 `resolver: Arc<NameResolver>`；`route_group(app, runtime, sinks, resolver)` /
      `route_group_with(deliver, resolver)`
- [x] 新增 `GET /hook/{source}/session-name`（`Query<SessionNameQuery>`），恒 `200 {"name": Option<String>}`
- [x] 用例：`session_name_returns_the_user_title` / `session_name_is_null_for_automatic_titles` /
      `session_name_is_null_for_unknown_or_missing_session` / `session_name_requires_the_hook_token`
- [x] 变异验证：去掉 `title_source == User` 判据 ⇒ 第二条用例必红

## 3. 组合根接线

- [x] `agent/hooks/boot.rs::boot(..., sinks, resolver)` 透传
- [x] `app/boot.rs` 装配 `Arc::new(live_sessions::wiring::hooks::cli_session_name)`（与 sinks 并列，
      并在注释里点明 push/pull 的对称关系）
- [x] 既有调用点（含测试）同步改签名；`cargo test` 全绿

## 4. pi 模板（唯一写点）

- [x] `syncSessionName()`：能力检测 → coords() → GET → `name` 判空/幂等 → `pi.setSessionName(name)`
- [x] 调用点：`agent_start`、`session_start`、完成腿（`agent_settled` / `agent_end`）
- [x] 锚点用例 `pi_template_writes_the_user_name_back_to_the_cli`（handler 体内 + 剔注释）

## 5. omp 模板（对称腿）

- [x] 同 §4（`neeko-omp-status.ts` 无花名册，完成腿为 `agent_end`）
- [x] 独立锚点用例 `omp_template_writes_the_user_name_back_to_the_cli`

## 6. 文档

- [x] `.trellis/spec/backend/agent-hooks-domain.md`：新增「名字写回」小节 + 能力表
      （pi / omp 可写，claude 系 / codex 不可写；opencode 待验证）
- [x] `.trellis/spec/backend/session-title-domain.md` §3 观测通道表：补「Neeko → CLI 写回」一行
- [x] `src-tauri/src/agent/hooks/templates.rs` 的 wire 契约注释补 GET 端点

## 7. 收尾

- [x] `pnpm check:quick` 一次，绿（15 条护栏全过）
- [x] `pnpm test:rust` 观察：3578 lib + 123 集成，0 failed
- [x] **真机验收（pi）**：用户实测「改动生效了」（2026-12-02）
- [x] `add_session.py`；不主动提交（等用户确认后再提交）

## 执行记录（2026-12-02）

变异验证（按预期变红，验证后已还原）：

| 变异 | 结果 |
| --- | --- |
| `writable_cli_name` 去掉 `title_source == User` | `only_a_user_title_is_written_back_to_the_cli` 红（`Native` 被当成可写回） |

模板运行时行为（Node harness 实测，`pi` 对象 stub + 假 fetch）：

```
url:             http://127.0.0.1:9/hook/pi/session-name?session=pty-1
setSessionName:  我自己的名字                    ← 有名字就写
第二次同回合:     setSessionName: null           ← 幂等（getSessionName() 已同名）
旧版 pi（无 API）: 只有上报 POST，无 name GET     ← 能力检测生效且不抛错
```

实现与设计的偏差（一项）：

1. `NameResolver` 的签名是 `Fn(&str) -> Option<String>` 而不是设计里的 `Fn(&AppHandle, &str)`：
   `AppHandle` 由闭包在组合根捕获即可，路由组状态因此不必持有它 —— 测试缝
   （`route_group_with`）也就不需要伪造 `AppHandle`。

## 复核修复（2026-12-02，neeko-check 一轮）

| 级别 | 问题 | 修法（复用点） |
| --- | --- | --- |
| Block | `registry.rs` 用 `&id[..8]` 打日志前缀，`native_session_id` 是**外部 CLI** 的任意 UTF-8 ⇒ panic（已 rustc 复现），panic 点在锁外收尾 ⇒ 该条上报的 bump/落盘/其余 sink 全部中断 | 新增原语 `common::text::char_prefix`（UTF-8 安全、零分配）+ `live_sessions::log_id::short`（日志策略），注册表 6 处与 `placeholder::short_id` 全部改用它 |
| Block 判据 | 调用点级用例**证明不了**任何事（`log::info!` 实参惰性求值：回退 `&id[..8]` 时注册表非 ASCII 用例仍绿） | 判据钉在 `log_id::tests::a_non_ascii_id_never_panics`（变异验证：退回字节切片 ⇒ 红） |
| Warning | 三处模块头仍写「handler 的契约是恒定 204」，与新的 200 路由互斥 | 改为「两种路由各自只有一种出站状态」+ 表格说明 |
| Warning | `Query` 抽取器拒绝 = 400，是本路由未声明的第二种出站状态 | handler 接 `Result<Query<…>, QueryRejection>`，拒绝归一为 `null`；用例 `a_malformed_query_still_answers_json_null` |
| Warning | `Path(_source)` 未使用 ⇒ 未登记来源也能读名字（与 POST 的白名单不对称） | `validation::registered_source` 抽成纯查找，上报与名字查询共用；用例 `session_name_is_null_for_an_unregistered_source` |
| Warning | 组合根接线无判据（本仓已为同失效类立过判据） | `session_name_resolver` 函数化 + `app::boot::tests::the_name_resolver_is_wired_into_the_hook_endpoint`（两条断言各做一次编译通过的变异验证） |
| Nit | 模板里 `x-neeko-agent-hook-token` 字面量翻倍 | 模板内 `const AUTH_HEADER`（pi / omp），两处引用 |
| Nit | 稳态路径白克隆 `previous` | 只在 Rejected / Rebound 两条日志分支克隆 |
| Nit（不做） | resolver 是单值参数（每加一个「拉取型问题」多一个位置参数） | 只有一项实现时抽象是猜测；已在 `NameResolver` 文档记下**触发条件**：出现第二项查询时收敛成结构，不加第 4 个参数 |

复核后：`pnpm test:rust` 3584 lib + 125 集成全绿；`pnpm check:quick` 15 条护栏全绿；
变异验证 4 条全部按预期变红（字节切片 / 空壳解析器 / 实参表未接 / 白名单+Query 归一）。
