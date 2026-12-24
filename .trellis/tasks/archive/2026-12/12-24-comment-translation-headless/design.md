# Design：无会话注释翻译与 hook 静音

## 1. 现状与根因事实（已代码/本机验证）

- 前端 `TranslationTurn.run(prompt, signal): Promise<string>`（`src/features/editor/translation/pipeline.ts`）只消费最终完整文本；现 `tauriTurn.ts` 把 `text_delta` 攒 buffer 到 `turn_end` 才 resolve，但每次 `run` 都 `startTranslation` 新建会话（`pi`/ACP 每批新起进程）。
- `tr_` 会话没进 live-sessions，但 hook `attribution.rs` 第 1 级要求 `neeko_session_id`+`project_id` 同时非空（`NEEKO_PROJECT_ID` 全仓无注入点）→ 掉到 cwd 归因 `cli:<native>` → `instance_visible` 恒 false → 每批完成弹系统通知。
- 已本机 `--help` / 源码核实：
  - Claude Code 2.1.332：`--no-session-persistence`（仅 `--print` 有效，不落盘）；`--bare` 会禁 OAuth/keychain，禁用；`--permission-mode dontAsk` 合法；`--disallowedTools` 接受逗号分隔单值；stdin 管道输入是标准 `-p` 用法。
  - Pi 1.11.0：`--no-session`（内存 `SessionManager.inMemory`，不写文件）、`--no-tools`；`main.js::readPipedStdin` 在非 rpc 且 stdin 非 TTY 时读 stdin，`initial-message.js` 无位置消息时 `initialMessage = stdinContent`；`print-mode.js` text 模式只把 `content.type === "text"` 写 stdout（错误 `console.error` + exit 1）。已安装 `neeko-pi-status.ts` 对无文件 session 走 `isChildSession` 本就不上报。
  - Codex 0.174.0：`codex exec --ephemeral` 不落盘 rollout；`-` 表示从 stdin 读 prompt；`--json` 输出事件流（本地二进制 strings 取证事件名 `turn.completed` / `turn.failed` / `item.completed`，item 类型 `agent_message` 字段 `text`）；`-c notify=[]` 为合法 TOML override 关掉 `notify`。
  - OpenCode 2.1.4：`opencode run` 无 `--no-session`；serve V1/V2 协议差异已由 `ServeAdapter` 处理；`ServeSession.cancel()` 发 `SessionRequest::Cancel`（`request.rs` 中 POST `abort_path`：V1 `abort`、V2 `interrupt`）并关闭 `event_rx`；`run_event_pump` 在 `event_rx` 关闭后下一次 `process_buffered_lines` 返回 false 即退出（不会泄漏 SSE 泵）。

## 2. 后端模块结构（红线 6 薄命令、红线 9 薄 `mod.rs`）

将 `src-tauri/src/agent/chat/translation.rs` 迁为目录模块 `src-tauri/src/agent/chat/translation/`（`agent/chat/mod.rs` 的 `pub mod translation;` 不变）：

```
translation/
├── mod.rs        # 只 mod 声明 + pub use（导出两个 command 与 DTO、测试钩子）
├── types.rs      # TranslationRequest（保留字段名/serde camelCase）+ 常量（超时、静音前缀）
├── mute.rs       # MuteRegistry（有界静音集合）+ 静态实例 + should_drop_hook(event) 纯函数
├── profile.rs    # HeadlessProfile 数据表、profile_for_agent、build_headless_args、输出解析纯函数
├── process_once.rs # 调 core::exec 执行 headless 单 turn（stdin + cancel/timeout）
├── session_once.rs # 驱动 Box<dyn AgentSession> 单 turn（collect TextDelta 到 TurnEnd）+ OpenCode 收尾
└── service.rs    # run_translation(req, run_id, state) 编排 + 在途 run 表 + 2 个 #[tauri::command]
```

`src-tauri/src/agent/chat/mod.rs`（或 `agent/chat/mod.rs` 对 `translation` 的声明）若原文件有 `mod tests` 内嵌测试：原 `translation.rs` 的 3 个测试（`tr_` 前缀 id、context mode 等）随结构调整更新为对新 DTO/常量/argv 的断言。

### 2.1 命令契约与 `lib.rs`

在 `service.rs` 实现两个薄 `#[tauri::command]`（只做参数校验 + 调度 service，红线 6）：

```rust
#[tauri::command]
pub async fn translation_run_once(
    req: TranslationRequest, // { agent_id, project_id, prompt, model_id } camelCase
    run_id: String,
    state: tauri::State<'_, crate::AppStateWrapper>,
) -> Result<String, AppError>;

#[tauri::command]
pub async fn translation_cancel(
    run_id: String,
    state: tauri::State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError>;
```

- `lib.rs:244` 把 `translation_stream` 替换为这两条命令路径。
- 移除 `agent/chat/events.rs` 的 `TRANSLATION_EVENT` 常量与 `src/shared/events.ts` 的 `TRANSLATION_EVENT`（同 diff 保持镜像数一致），同步更新 `src/shared/__tests__/sessionsEventConstant.test.ts`（去掉 `TRANSLATION_EVENT` import 与断言，保留 `AGENT_CHAT_EVENT` 不等断言）。
- `agent/chat/commands.rs` 中 doc 注释提到 `translation_stream` 的行可顺带改成一般描述（避免误导，不影响测试）。

### 2.2 在途 run 注册表与 workspace/target 解析

- `service.rs` 内模块级静态：
  `static RUNS: LazyLock<std::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>>`（`std::sync::Mutex` 只在同步插/删时持锁，**绝不跨 `.await` 持锁**）。
- `run_translation` 流程：
  1. 校验 `run_id` 非空；`let (tx, rx) = oneshot::channel::<()>();` 插入 `RUNS`（同 `run_id` 重复：先取消旧项再覆盖或直接报错——选后者：重复 `run_id` 返回 `Err(InvalidInput)` 防串台，前端用 `crypto.randomUUID()` 不会撞）。
  2. `let result = run_translation_inner(req, state, rx).await;`
  3. 从 `RUNS` 移除 `run_id`；返回 `result`。
- `translation_cancel(run_id)`：锁内 `remove(&run_id)` 取出 sender（取出即让后续重复 cancel 幂等无害；`run_translation` 收尾 remove 时 key 已不在也无害），锁外 `let _ = tx.send(());`，返回 `Ok(())`。
  - 注意：`rx` 的接收方 future 用 `async move { let _ = rx.await; }` —— **sender 被 `translation_cancel` drop 或 send 时 `rx.await` 都会完成**！这意味着 `run_translation` 收尾时必须先把 sender 从 map 移除**或**确保 cancel sender 只在 map 持有（第 3 步 `RUNS.remove` 会 drop sender → 若那时 `cancel_rx` 已被 await 完且无后续 select 使用，无影响）。更稳妥：把 `oneshot::Receiver` 在内部包成可复用 `tokio::sync::watch::Receiver<bool>`？不必过度设计——inner 执行完成后不再 await `rx`，收尾 remove sender 时 inner 已结束，安全。唯一注意 `process_once` 的 cancel future 在 `run_inner` 内被 `select!` 消费，正常完成后 `select!` 分支退出不再使用 `rx`。
- `run_translation_inner` 解析执行环境：
  - `let agent = resolve_agent_config(&state, &req.agent_id)?;`
  - `let workspace = WorkspaceSession::main(req.project_id.clone());`（保持 `WorkspaceSession::main` 命名构造点，满足 `check_workspace_session_addressing` 护栏，不手写 `WorkspaceSession { .., None }` 字面量）
  - `let (target, repo) = state.resolve_workspace_target(&workspace).await?;`（返回 `(ExecTarget, WorkspaceRef)`，`repo.root()` 与既有 `resolve_workspace_ctx` 同源）；`let cwd = repo.root().to_string();`
  - 策略选择顺序：
    1. `profile_for_agent(&agent)` 命中 → `process_once::run_headless_turn(...)`；
    2. `agent.chat` 是 `Serve`（OpenCode）→ 走 `session_once` + `ServeAdapter`（`adapter_for(&agent)?`）+ `opencode::delete_session_by_id`；
    3. 其它 `config.chat.is_some() && chat_enabled != Some(false)`（自定义 chat / mockAgent）→ 回退 `session_once`（不调用 DELETE，结束后 `session.cancel()`，native `resume_id` 若有也加入静音集合）；
    4. 其它 → `Err(AppError::Unsupported("该 agent 不支持无会话翻译"))`。

### 2.3 `core::exec` / `common::executor` 增加带 stdin 的可取消采集（红线 1）

现有 `collect_child_output_streaming_cancellable` 一进来就 `drop(stdin)`，无法送 prompt。改动：

1. `src-tauri/src/common/executor/collect.rs` 新增：
   ```rust
   pub async fn collect_child_output_stdin_cancellable<C>(
       mut child: ExecChild,
       stdin_data: Vec<u8>,
       cancel: C,
   ) -> Result<ExecOutput, ExecError>
   where C: Future<Output = ()> + Send
   ```
   - `let (stdin, stdout, stderr) = child.take_stdio(); let (wait, kill_fn) = child.into_wait_and_kill();`
   - `write_stdin` 异步块：`if let Some(mut w) = stdin { w.write_all(&stdin_data).await.ok(); let _ = w.shutdown().await; }`（BrokenPipe 忽略：子进程提前退出时主分支读 exit code / stdout）。
   - 主分支：`let io = async { tokio::join!(write_stdin, collect_streams(stdout, stderr, wait, None)).1 };` —— `join!` 保证写 stdin 与并发读 stdout/stderr **同时进行**（防大 prompt 撑满管道死锁），stdin 写完立即 shutdown 发 EOF（`pi -p` 的 `readPipedStdin` 与 `claude -p` 必须等 EOF 才开跑）。
   - `tokio::select!` 在 `io` 与 `cancel` 之间裁决；`cancel` 分支复用 `await_kill_bounded(kill_fn, KILL_GRACE)` 并返回 `Err(ExecError::Killed)`。
   - 在 `common/executor/mod.rs` re-export 该函数。
2. `src-tauri/src/core/exec.rs` 新增 facade（业务域只调它，红线 1）：
   ```rust
   pub async fn run_stdin_cancellable(
       target: &ExecTarget,
       cmd: &str,
       args: &[&str],
       spec: SpawnSpec<'_>,
       stdin_data: &[u8],
       cancel: impl Future<Output = ()> + Send,
   ) -> Result<ExecOutput, ExecError>
   ```
   内部 `spawn(target, cmd, args, SpawnSpec { kill_tree: true, ..spec }).await?`（**强制 `kill_tree: true`**）再交给 `collect_child_output_stdin_cancellable`。
3. 单测：`collect.rs` 用 `tokio::io::duplex` 构造带 stdin 的 `ExecChild`，断言写入字节被完整读到且 reader 收到 EOF、`cancel` 触发时 kill 闭包被调用且返回 `Killed`；`core/exec.rs` 若已有本地 echo 测试可补一条 `cat`（仅 Local target 存在性测试，夹具路径用 `temp_dir`）。

### 2.4 `profile.rs`：headless 数据表与纯函数

```rust
pub(crate) enum HeadlessOutput { PlainText, CodexJsonl }

pub(crate) struct HeadlessProfile {
    pub key: &'static str,             // "claude" | "pi" | "codex"
    pub base_args: &'static [&'static str],
    pub model_flag: &'static str,      // "--model" | "-m"
    pub stdin_marker: Option<&'static str>, // codex Some("-")，其余 None
    pub output: HeadlessOutput,
}
```

- 匹配规则 `profile_for_command_or_id(command: &str, agent_id: &str) -> Option<&'static HeadlessProfile>`：
  - 先取 `command` 的 basename 去扩展名/后缀（小写化后 `trim_end_matches` 处理 `.exe` / `.cmd`）：`"claude"` → claude profile、`"pi"` → pi profile、`"codex"` → codex profile；
  - 若 `command` 为空或不命中再按 `agent_id`：`"claude-code"` → claude profile、`"pi"` → pi、`"codex"` → codex。支持用户自定义 id 指向 `claude` 二进制的场景。
- `base_args`：
  - Claude：`["-p", "--no-session-persistence", "--output-format", "text", "--permission-mode", "dontAsk", "--disallowedTools", "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch"]`
  - Pi：`["-p", "--no-session", "--no-tools"]`
  - Codex：`["exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--color", "never", "--json", "-c", "notify=[]"]`
- `build_headless_args(profile, model_id: Option<&str>) -> Vec<String>`：`base_args` → 若 `model_id` trim 非空追加 `[profile.model_flag, model_id]` → 若 `stdin_marker` 为 Some 追加 marker（**放最后**，防止 Claude 可变通参吞掉后续 flag）。
- 可执行程序与 env（`process_once.rs`）：
  - `program = agent.command`（trim 非空；为空回退 `profile.key` 对应内置二进制名——如 `agent.command` 空时不用 headless，回退判 `is_cli_agent()`）。
  - env：`agent.resolved_chat_env()?`（复用 `!VAR` 解析；若返回 Err 映射 `AppError::InvalidInput`），转成 `Vec<(String, String)>` 后过滤掉 `NEEKO_SESSION_ID` 与 `NEEKO_HOOK_SILENT`（防用户配置伪造），再追加 `(NEEKO_HOOK_SILENT.into(), "1".into())`；映射为 `Vec<(&str, &str)>` 供 `SpawnSpec::with_env`。
  - 用 `core::exec::run_stdin_cancellable(&target, program, &args, SpawnSpec::new().with_cwd(Some(&cwd)).with_env(&env_refs).kill_tree(), prompt.as_bytes(), cancel_future)`。
  - `cancel_future`：同时监听 `cancel_rx` 与单批超时 `TURN_TIMEOUT`（常量 `Duration::from_secs(120)`），用 `Arc<AtomicBool>` 标记是否为超时触发：
    ```rust
    let timed_out = Arc::new(AtomicBool::new(false));
    // timeout 分支：timed_out.store(true, ...); cancel_arm 分支直接返回
    ```
  - 结果处理：
    - `Err(ExecError::Killed)`：若 `timed_out` → `Err(AppError::Agent("翻译批次超时已终止"))`，否则 → `Err(AppError::InvalidInput("翻译已取消"))`（或专用消息；`execute` 在 abort 时会据 signal/代次丢弃结果，失败计数不会被误记——**核对 `translateSegments` 对 turn reject 的处理**：transport 失败会把批次标记失败。当用户主动 `stop()` 取消时，`pipeline.ts` 的 `signal.aborted` 已置 true，`translateSegments` 对 aborted signal 走 aborted 分支而不计失败——**实现时需读 `translateSegments.ts` 确认 signal.aborted 时的 catch 分支**，保证用户点「停止」不弹出 transport 失败通知）。
    - `Ok(output)`：`exit_code != 0` → `Err(AppError::Agent(format!("{program} exited {code}: {stderr_tail}")))`（stderr 截尾 500 字符，去换行控制字符）。`PlainText` → `clean_text(stdout)`（trim + 去外层代码围栏）且非空（空输出报错让 strict/失败逻辑看到真实失败，还是允许空译文由 `parseTranslationArray` 处理？返回原始 `clean_text` 字符串交给 `parseTranslationResponse` 统一判校验失败更一致——若 stdout 全空白返回空字符串交给 `parseTranslationResponse` 报错即可，不额外特判）。`CodexJsonl` → `parse_codex_jsonl(&stdout)`。
- `clean_text`：去 `\r\n` 归一为 `\n`（**内部空白不动**），去首尾空白；若整体被一对 ```` ```...``` ```` 包裹则去围栏（复用思路不跨域 import `git::clean_ai_output`，纯函数 30 行内自写自测）。
- `parse_codex_jsonl(stdout: &str) -> Result<String, String>`（纯函数）：
  - 逐行 trim 后非空解析 JSON（非 JSON 行跳过——防御性 fail-open）；
  - `type == "item.completed" && item.type == "agent_message"` → 记录 `item.text`（取最后一个非空或覆盖更新 `last_text`）；
  - `type == "turn.failed"` → 记录 `error.message`（若有）到 `last_error`；
  - 结束：`last_error` 非空且 `last_text` 为空 → `Err(message)`；有 `last_text` → `Ok(clean_text(last_text))`；都没有 → `Err("codex 未产出 agent_message")`。

### 2.5 OpenCode 会话式无残留路径（`session_once.rs` + `AgentContext.ephemeral`）

1. `AgentContext`（`src-tauri/src/agent/chat/adapter.rs`）新增字段：
   `pub ephemeral: bool`（doc：临时一次性会话，不落 resume cursor；adapter 可用于标记会话/禁用权限）。所有 24 处 `AgentContext { ... }` 字面量构造点补 `ephemeral: false`（除翻译上下文外；含 `translation` 自己的 context builder 传 `true`，测试补断言）。
2. OpenCode 常量放公共层避免跨域私有模块引用：
   - 在 `src-tauri/src/common/agent/` 下合适位置（查 `common/agent/mod.rs`，新建小文件 `translation.rs` 或放 `descriptor.rs`）声明：
     `pub const OPENCODE_TRANSLATE_SESSION_TITLE: &str = "[neeko-translate]";`
     与判定函数 `pub fn is_opencode_translate_title(title: &str) -> bool { title.starts_with(OPENCODE_TRANSLATE_SESSION_TITLE) }`（唯一判据，扫描与写入共用）。
3. `protocol.rs`（`opencode` 内部 `pub(super)` 保持）：
   - `ServeProtocol::session_delete_path(self, session_id: &str) -> String`：`format!("{}/session/{session_id}", self.prefix())`（V1 `/session/:id`、V2 `/api/session/:id`）。
   - `session_create_body`：当 `ctx.ephemeral` 时 `body["title"] = json!(OPENCODE_TRANSLATE_SESSION_TITLE)`，并覆盖权限为 deny：
     - V1：`body["permission"] = json!([{ "permission": "*", "pattern": "*", "action": "deny" }])`
     - V2：`body["permissions"] = json!([{ "action": "*", "resource": "*", "effect": "deny" }])`
     （普通 `ephemeral: false` 行为逐字不变；为 V1/V2 各补一条 `session_create_body` 测试断言 title 与 deny 字段，以及非 ephemeral 不回归）。
4. `opencode/adapter.rs` 或 `opencode/session_cleanup.rs`（在 `opencode/mod.rs` 导出 `pub(crate) use`）：
   `pub(crate) async fn delete_session_by_id(session_id: &str) -> Result<(), AppError>`：
   - 通过 `serve_connection(&[], &Default::default())`？**注意**：`serve_connection` 是 `OnceCell`，已初始化时忽略入参返回缓存连接；但为防万一（`create` 已先初始化），`delete_session_by_id` 接收调用方已拿到的 `&ServeConnection`？`ServeConnection` 类型是 `pub(super)`。更简洁：在 `ServeAdapter` 上实现 `pub(crate) async fn delete_serve_session(&self, session_id: &str) -> Result<(), AppError>`（`self` 有 `cmd` 与 `env` 字段，直接 `serve_connection(&self.cmd, &self.env).await?` 零风险拿同一连接），内部 `self` 所在的 `ServeAdapter` 实例在 `session_once` 里持有。
   - 请求：`client.delete(format!("{}{}", conn.base_url, conn.protocol.session_delete_path(session_id))).send()` 包 `tokio::time::timeout(5s, ...)`；检查 HTTP `is_success()` 与非 `text/html`（防 SPA 回落假成功）；失败返回 `Err`，调用方只 `log::warn!` 不覆盖主结果（不掩盖成功译文）。
5. `session_once::run_ephemeral_session_turn`：
   - 入参：`adapter: &dyn AgentAdapter`（或 `&ServeAdapter` 与通用回退分开包装）、`ctx: AgentContext`（`ephemeral: true`、`prompt: req.prompt`、`mode: "auto"`、`session_id: "tr_..."` 同原生成规则）、`cancel_rx`、可选 `after_turn: Option<Box<dyn FnOnce(String)>>`（OpenCode 传删除 native session 回调；更直白：`run_session_turn(...) -> (Result<String, AppError>, Option<String /*native_sid*/>)` 或把 cleanup 写成一个 `trait`/闭包参数 `cleanup: impl AsyncFnOnce(Option<String>)` —— 选最简：函数返回结果前内部接受 `on_cleanup_native: impl FnOnce(String) -> Fut` 参数，OpenCode 传删 session 闭包，通用回退传 no-op 闭包；闭包参数泛型无 trait object 开销）。
   - 步骤：
     1. `let mut session = adapter.create(&ctx).await?;`
     2. `let native_sid = session.resume_id(); if let Some(sid) = &native_sid { mute::mute_native_session(sid); }`（**`create` 里 `ctx.prompt` 非空时 `attach_streaming` 已把首轮 prompt 发出**，native_sid 在 `create` 返回后立刻拿到并加入静音集合——在 `session/new` 到登记之间极短窗口内即便有 hook 早到，`tr_` 会话尚无 turn_completed（turn 还没结束）也不会弹完成通知；`permission.asked` 已被 session 级 deny 封死）。
     3. `let outcome = drive_turn_to_text(session.as_mut(), deadline, cancel_rx).await;`
     4. 清理（任何结果都执行）：
        - `let _ = tokio::time::timeout(Duration::from_secs(3), session.cancel()).await;`（发 Cancel → abort HTTP；关 `event_rx` → 停泵；`drop(session)` 释放 `request_tx` 让 request loop 退出）。
        - 若 `native_sid` 存在（OpenCode 路径）→ 调 `delete_serve_session`（超时 5s，失败仅 warn）。
     5. 返回 `outcome`。
   - `drive_turn_to_text` 纯驱动循环（便于 mock `AgentSession` 单测）：
     - `tokio::select!` 三臂：`session.next()` / `sleep_until(deadline)` / `cancel_rx`（`Pin` 住 `oneshot::Receiver` 用 `&mut` 反复 select）；
     - 事件匹配：`TextDelta` 追加；`TurnEnd { reason: Completed, .. }` 或 `SessionDone { reason: DoneReason::Completed, .. }` → 返回 `Ok(clean_text(&buf))`；`TurnEnd { reason: Stopped|Error, .. }` / `SessionDone { reason: ... }`（非 Completed）/ `Error { message, .. }` → `Err(AppError::Agent(...))`；`RequestApproval { call_id, .. }` → `session.send(SessionRequest::Approve { call_id, allow: false }).await`（兜底防 `permission.asked` 外部 hook 前已被服务端静音，同时保证协议不卡住）；`UserInput` → 返回 `Err(AppError::Agent("翻译 agent 请求额外输入，已终止"))`（上层清理会 cancel）；`None` → `Err(AppError::Agent("翻译会话提前结束"))`；其它事件忽略。

### 2.6 Hook 静音双保险

**A. 环境变量与模板（源头不发出）**
- `src-tauri/src/common/identity_env.rs`：
  - `pub const NEEKO_HOOK_SILENT: &str = "NEEKO_HOOK_SILENT";`
  - 加入 `AMBIENT_KEYS`；单测 `AMBIENT_KEYS.len()` 改 `7`、遍历包含断言补 `NEEKO_HOOK_SILENT`。
  - 已核实 `local.rs` / `wsl.rs` 先按 `AMBIENT_KEYS` `env_remove`、再应用显式 `opts.env`，所以 spawn 显式传 `NEEKO_HOOK_SILENT=1` 一定生效，普通子进程继承不到。
- 模板（`src-tauri/src/agent/hooks/templates/`）：
  - `neeko-report.mjs`：`main()` 第一行加 `if (process.env.NEEKO_HOOK_SILENT === "1") return;`（或模块顶层 `if (process.env.NEEKO_HOOK_SILENT === "1") process.exit(0);`——放模块顶层最稳，连 `readFileSync(0)` 都不会执行；用 `main` 首行 `return` 也可，不读 stdin 直接退出，`main()` 后面 `.catch` exit 0 保持 exit 0 契约）。
  - `neeko-pi-status.ts` / `neeko-omp-status.ts`：定义 `function hooksMuted() { try { return process.env.NEEKO_HOOK_SILENT === "1"; } catch { return false; } }`，在 `post(...)` 第一行与 `syncSessionName(...)` 第一行各加 `if (hooksMuted()) return;`。
  - `neeko-opencode-status.js` / `neeko-opencode-status-v2.js`：在 `post(...)` 第一行加 `if (process.env.NEEKO_HOOK_SILENT === "1") return;`（`try` 包一层与文件风格一致）。
  - 在 `templates/tests.rs` 补一条测试：5 个模板均包含 `NEEKO_HOOK_SILENT` 守卫字符串；`pi`/`omp` 模板断言 `syncSessionName` 函数体内也含守卫（防只改 `post` 漏写名字同步的半改状态）。

**B. 服务端 `mute.rs` 与 ingest 闸门（兜底已安装旧 shim / 共享 serve 插件）**
- `MuteRegistry`（`std::sync::Mutex<BTreeMap<String, u64> 或 (HashSet, VecDeque)>`）：
  - 容量上限 `MAX_MUTED_NATIVE_SESSIONS = 2048`：插入时若 key 已存在直接返回；若达到上限从 `VecDeque` pop 最老 key 并从 `HashSet` 移除，再插新 key（FIFO 有界，永不 OOM，也不依赖系统时钟做单测）。
  - `pub(crate) fn mute_native_session(id: &str)`（trim 非空才插）与 `pub(crate) fn is_native_session_muted(id: &str) -> bool` 操作模块级 `static MUTE_REGISTRY: LazyLock<MuteRegistry>`。
  - 纯函数 `pub(crate) fn is_suppressed_hook(event: &HookEvent) -> bool`：
    1. `event.hints.neeko_session_id.as_deref().map(str::trim).is_some_and(|id| id.starts_with("tr_"))` → true；
    2. `is_native_session_muted(&event.agent_session_id)` → true；
    3. 否则 false。（用参数化辅助 `is_suppressed_hook_with(event, &registry)` 便于单测隔离，不依赖全局顺序）。
- 接线位置：`src-tauri/src/agent/hooks/ingest/dispatch.rs::via_blocking_pool` 返回闭包内、`runtime.spawn_blocking` **之前**：
  `if crate::agent::chat::translation::is_suppressed_hook(&event) { return; }`
  - 一处拦截同时挡住 `notification_sink` 与 `live_sessions` sink；仍在 handler 返回 204 的 fail-open 语义内（handler 调完闭包立刻 204，零副作用）。
  - 确认 `translation` 模块对 `agent::hooks::ingest` 的可见性（`agent::chat` 与 `agent::hooks` 同级，把 `is_suppressed_hook` 设为 `pub(crate)`，`translation/mod.rs` `pub(crate) use` 导出）。

### 2.7 存量 History 缓存与 `OpenCodeAdapter` 过滤

- `OpenCodeAdapter`（`src-tauri/src/conversation/adapters/opencode/`）：
  - 查 SQL / row 组装处：`v1.rs:53`（`SELECT s.id, s.title, ...`）、`v2/query.rs:24`（`SELECT v.id, v.title, ...`）。
  - 最稳做法：在 SQL `WHERE` 里直接排除 title 以该前缀开头的行（`AND (title IS NULL OR title NOT LIKE '...%')`，`LIKE` 转义注意 `[` 在 SQLite `LIKE` 里不是通配符——SQLite `LIKE` 通配符只有 `%` 和 `_`，`[` 是普通字符，因此 `NOT LIKE '[neeko-translate]%'` 可直接用！），或在 Rust 行迭代处 `if is_opencode_translate_title(title.as_deref().unwrap_or("")) { continue; }` —— **Rust 侧过滤更好单测且不依赖 SQL 方言**，同时检查 `v1.rs`/`v2.rs` 是否还有按 project/分页查询的其它查询分支（grep 所有 `SELECT .*title` 确保 v1 和 v2 的 meta 列表与按 id 取 meta 两处都过滤，或统一在 `OpenCodeAdapter::parse_all_metas_for_project` / 单条解析出口过滤——读代码后选能覆盖「全量扫描 + 分页扫描」单点）。
  - `conversation` 的 `manager` 缓存与 `~/.neeko/conversation-index.json`：既然扫描源头 `parse_all_metas*` 已过滤，下次重扫刷新后即不再出现；新会话本来 title 就带标记、落盘几分钟内即 DELETE，扫描大概率根本看不到它。

### 2.8 前端改造

1. `src/features/editor/api/translationApi.ts`：
   - 改为 `TranslationRunRequest { agentId, projectId, prompt, modelId? }`、`runTranslationOnce(req, runId): Promise<string>`（invoke `'translation_run_once'`，参数 `{ req, runId }`）、`cancelTranslationRun(runId): Promise<void>`（invoke `'translation_cancel'`，参数 `{ runId }`）。文件头注释更新为无会话一次性翻译。
2. `src/features/editor/translation/tauriTurn.ts`（保留路径与 `createTauriTurn` 签名；它在 `check_editor_perf_contracts` 定时器白名单内）：
   - `run(prompt, signal)`：
     - `const runId = crypto.randomUUID();`
     - 立即 `const promise = runTranslationOnce({ agentId, projectId, prompt, ...(modelId ? { modelId } : {}) }, runId);`
     - 若 `signal.aborted` 初始为 true：立即 `void cancelTranslationRun(runId).catch(() => {})` 并 reject（或直接先不发请求返回 reject——选先判 `if (signal.aborted) return Promise.reject(new Error('translation aborted'))` 零请求）。
     - 定时器：用单个 `setTimeout` 递归调度或 `setInterval`（200ms）检查 `signal.aborted`：为 true 时 `void cancelTranslationRun(runId).catch(() => {})`，并 reject 外层 promise（确保前端立即收到 abort，不等后端网络收尾）——用 `Promise.race` + 显式 settle guard（`settled` 标志只 resolve/reject 一次），`finally` 清理 timer。保证绝不挂 `listen`、不再 import `TRANSLATION_EVENT` / `@tauri-apps/api/event` / `SequencedEvent`。
3. `src/shared/events.ts` 删除 `TRANSLATION_EVENT`；`src/shared/__tests__/sessionsEventConstant.test.ts` 删除对应 import 与 `not.toBe(TRANSLATION_EVENT)`（或改与已有其他常量比对）。
4. `src/features/editor/components/__tests__/TranslationView.test.tsx`：
   - mock `invoke`：`translation_run_once` 推入 deferred 队列并返回其 promise，`translation_cancel` 返回 resolved；去掉 `listen` / `emitEvents`（若无他用可删 mock，或保留空 `listen` 不需要——删干净更真实）。
   - 用例 1 保持全部断言（未点击不发请求；点击后请求 `req.prompt` 含 `[0] Hello world.` 与 `[1] Second paragraph.`；resolve `JSON.stringify(['你好', '世界'])` 或原格式 `'["你好", "世界"]'` → 显示译文、双语对照、「重新翻译」出现）；注意原文 `emitEvents` 给的 delta 是 `'["你好", "世界"]'`，直接 resolve 该字符串。
   - 用例 2（失败重试）：第一次 reject `new Error('boom')` → 出现 Retry 按钮 → 点击后 `translation_run_once` 调用达 2 次（resolve 成功译文验证恢复更佳）。
   - 用例 3（停止按钮）：第一次 deferred 保持 pending → 「停止翻译」按钮存在 → 点击停止 → 断言调用了 `translation_cancel`（增强断言）。
5. `src/shared/utils/agents.ts` `isTranslatableAgent`：
   - `TranslatableAgentShape` 增加可选 `command?: string`；
   - 新增私有/导出判据 `supportsHeadlessTranslationAgent(agent)`：检查 `command` basename（去 `.exe`/`.cmd` 小写）属于 `claude`/`pi`/`codex`（注意 `pi` 已有 chat 也兼容）或 `id` 为 `claude-code`/`codex`（opencode 走 chat 已覆盖）；
   - `isTranslatableAgent` = `agent.enabled !== false && (supportsHeadlessTranslationAgent(agent) || (Boolean(agent.chat) && agent.chat_enabled !== false))`。
   - 更新 `agents.ts` 中「能不能承接 AI 翻译」注释与对应单测（查 `src/shared/**/__tests__/*agents*` 或引用 `isTranslatableAgent` 的测试文件一并更新）。

### 2.9 红线与护栏核对清单

- 红线 1/2：headless 走 `core::exec::run_stdin_cancellable`（内部 `core::exec::spawn` → executor，Local argv 直传 `Command::new`，WSL/SSH 由 executor 处理 shell）；业务代码零 `Command` / `tokio::process::Command` / `sh -c`。
- 红线 3：无同步 `std::fs` / `std::process` 调用（全异步 I/O）。
- 红线 5：不新增 Event 名；删除 `TRANSLATION_EVENT` 双端同步，跑 `check_event_constants` 验证。
- 红线 6/9：command 函数在 `service.rs` 只做参数校验与调用 `run_translation`；`mod.rs` 只有 `mod` / `pub use`。
- 红线 13：Rust 测试夹具路径用 `tempdir()`/`temp_dir()`，禁硬编码 `/tmp/...` POSIX 字面量（字符串路径 fixture 若只是纯数据非真实路径也尽量用 tempdir 推导）。
- 组件规模：Rust 文件注意仓库是否有限制（`check_component_size` 只管前端 ≤300 行；前端 `tauriTurn.ts`、`agents.ts`、`translationApi.ts` 均远小于 300 行）。
- 自定义 agent env：`resolved_chat_env()` 失败时上抛 `InvalidInput`（与 `launch_spec_for` 既有原则一致）。

## 3. 测试与变异计划

- Rust 纯函数/单测：
  - `profile.rs`：三个 CLI argv（含无会话 flag、无 `--bare`、模型 flag、stdin marker 在最后）；`command` basename / `.exe` / 自定义 id 映射；`clean_text`（围栏、CRLF、空白保留）；`parse_codex_jsonl`（多条消息取最后、`turn.failed` 报错、混合非 JSON 行、无 agent_message 报错）。
  - `collect.rs` 新增 `collect_child_output_stdin_cancellable`：stdin 写入被完整接收、EOF 送达、cancel 触发 kill 且返回 `Killed`。
  - `mute.rs`：容量淘汰（FIFO 上限）、重复插入幂等、`tr_` 前缀 hook 判中、`tr_` 在普通 session id 中部不误判（只认前缀）、普通 id 不误杀。
  - `dispatch.rs` / `validation`：给 `is_suppressed_hook` 单测 + `via_blocking_pool` 不好直测（需 AppHandle）→ 把闸门抽成闭包 `fn gate_event<F: FnOnce(...)>(event, deliver: F)` 或直接断言 `should_suppress` 纯函数 + 静态/代码审查确认接线；同时给 `templates/tests.rs` 补 5 模板守卫断言。
  - `protocol.rs` / `opencode`：`session_delete_path` V1/V2；`session_create_body` ephemeral title/deny 与普通 chat 不回归；`AgentContext.ephemeral` 编译期全构造点更新。
  - `session_once.rs`：用假 `AgentSession`（`VecDeque<StreamEvent>` + 记录 send 的 `Vec<SessionRequest>`）测：TextDelta 合并到 TurnEnd、Error 传播、RequestApproval 自动 reject、UserInput 终止、cancel_rx 中断并触发 cleanup 回调（记录 cleanup 被调用且带 native_sid）、超时触发 cleanup。
  - `conversation` `OpenCodeAdapter`：在内存 SQLite fixture 插入正常会话与 `[neeko-translate]` 会话，断言扫描只返回正常会话（v1/v2 视现有 fixture 工具覆盖）。
- 前端单测：
  - 新增 `src/features/editor/translation/__tests__/tauriTurn.test.ts`（若目录无 `__tests__` 则按邻近约定建）：mock `../../api/translationApi`（同目录相对路径或 alias 按现有 mock 习惯）；测 resolve 文本直接返回、不订阅事件、abort 后调 `cancelTranslationRun` 并 reject、错误透传、timer 清理（fake timers 后无残留调用）。
  - 更新 `TranslationView.test.tsx`、`sessionsEventConstant.test.ts`、`agents` 相关测试。
- 变异验证（手动临时改代码跑单测确认红后恢复）：
  1. Claude `base_args` 去掉 `--no-session-persistence` → profile 测试红。
  2. `is_suppressed_hook` 去掉 `tr_` 前缀分支 → mute 测试红。
  3. OpenCode 扫描过滤删掉 → 扫描测试红。
  4. `tauriTurn.ts` 不在 abort 时调 cancel → `tauriTurn.test.ts` 红。
