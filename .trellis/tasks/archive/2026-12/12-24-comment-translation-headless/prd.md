# 子任务 1：无会话注释翻译与 hook 静音

> 父任务：`12-24-comment-translation-headless-cursor`。与 `12-24-comment-translation-cursor` 无代码依赖。

## Goal

让注释翻译不再在 agent 侧产生会话记录、不触发 Neeko 的 hook 系统通知、不做每批建会话/自动起标题的额外开销，同时保留模型选择、渐进组产出、段缓存、strict 重试、停止/取消（Local / WSL / SSH 均走统一执行接口）。

## Requirements

- **R1 无状态一次性执行**：翻译 turn 改为「一个批次 prompt 进 → 完整文本出」的一次性请求，不再走 `AgentChatBridge` / `agent_chat_manager` / live-sessions / `TRANSLATION_EVENT`。前端 `TranslationTurn.run(prompt, signal)` 接口保持不变。
- **R2 原生无会话 headless（Claude Code / Pi / Codex）**：
  - `claude`：`claude -p --no-session-persistence --output-format text --permission-mode dontAsk ...`（prompt 走 stdin；**禁止默认 `--bare`**，避免禁用 OAuth/keychain）。
  - `pi`：`pi -p --no-session --no-tools ...`（prompt 走 stdin，已核实 `readPipedStdin` + `buildInitialMessage`）。
  - `codex`：`codex exec --ephemeral --skip-git-repo-check -s read-only --color never --json -c notify=[] ... -`（prompt 走 stdin；解析 stdout JSONL 中 `item.completed` 且 `item.type == "agent_message"` 的最终文本，`turn.failed` 视为失败）。
  - 模型 `modelId` 非空时传 `--model`（codex `-m`）并透传用户配置的 agent env（`resolved_chat_env` 解析 `!VAR` 引用）；prompt 一律走 stdin 避免 shell 转义与 Windows 32K argv 上限。
- **R3 OpenCode 无残留执行**：OpenCode 无原生 `--no-session` flag，继续使用 `Serve` 通道（`ServeAdapter` 处理 V1/V2 协议与模型切换），但须做到：
  - `AgentContext` 新增 `ephemeral: bool`（翻译传 `true`，普通聊天传 `false`）；ephemeral 会话 title 固定为 `[neeko-translate]`（共享常量），权限规则在会话级设为 deny（V1 `permission` / V2 `permissions`）以防 `permission.asked` hook。
  - 建会话后把原生 `serve_sid` 登记进进程内有界静音集合；执行完（含失败/取消/超时）必须 `cancel` + `DELETE` session（新增 `ServeProtocol::session_delete_path`：V1 `/session/{id}`、V2 `/api/session/{id}`）。
  - OpenCode 会话扫描（`OpenCodeAdapter` v1/v2）过滤 title 以 `[neeko-translate]` 开头的会话，即使进程崩溃来不及 DELETE 也不进 History。
- **R4 Hook 通知兜底静音**：
  - 新增 env 常量 `NEEKO_HOOK_SILENT`（值为 `"1"` 表示静音），加入 `AMBIENT_KEYS`（默认子进程先剥掉，显式 `env` 后写入生效）；headless spawn 显式传 `NEEKO_HOOK_SILENT=1` 且不注入 `NEEKO_SESSION_ID`。
  - 全部 5 个自家 hook 模板（`neeko-report.mjs`、`neeko-pi-status.ts`、`neeko-omp-status.ts`、`neeko-opencode-status.js`、`neeko-opencode-status-v2.js`）在所有 HTTP 出口（`post` 与 `syncSessionName`）顶部检查该 env 为 `"1"` 时立即返回（`neeko-report.mjs` 在读 stdin/坐标前 `exit(0)`）。
  - 服务端在 `hooks/ingest` 投递入口（`via_blocking_pool` 闭包进阻塞池前）统一丢弃：`hints.neeko_session_id` 以 `tr_` 开头、或 `agent_session_id` 在静音集合中的上报（对未更新 shim 与共享 `opencode serve` 插件均生效）。
- **R5 回退路径**：对于配置了 `chat` 但没有 headless profile 的自定义 agent（如自定义 ACP agent、mockAgent），允许回退到 `adapter_for(...).create` 跑单 turn（不经 `AgentChatBridge`/live-sessions），强制注册 native session id 到静音集合、结束后 `cancel` 会话；其 `tr_` session id 亦受服务端静音保护。
- **R6 取消与超时**：后端新增 `translation_run_once(req, runId)`（返回最终 `String`）与 `translation_cancel(runId)`（幂等）命令。`runId` 在途注册表统一管理；headless 取消/超时必须杀进程树（`kill_tree`）并有界返回；OpenCode/会话回退取消/超时必须发 abort 并清理 session。前端 `signal.aborted` 触发 `translation_cancel(runId)`，`run()` 尽快 reject 并清理定时器。
- **R7 前端与旧链路清理**：移除 `translation_stream`、`TRANSLATION_EVENT`（Rust 与 `src/shared/events.ts` 同 diff 删除，保持 `check_event_constants` 镜像数一致）与 `startTranslation` 事件流式调用。同步更新 `TranslationView.test.tsx`、`sessionsEventConstant.test.ts` 等受影响测试，保留/增强原断言强度。
- **R8 可选 agent 范围**：前端 `isTranslatableAgent` 允许具有已支持 headless profile（`command` basename 为 `claude`/`pi`/`codex`，含内置 `claude-code`/`codex`）或现有可用 `chat` 的 agent；`gemini`/`qoder` 等未实现 profile 且无 chat 的 agent 仍不显示。`chat_enabled: false` 只禁用 chat，不应禁掉 `claude-code`/`codex` 的 headless 翻译。

## Acceptance Criteria

- [ ] 选择 `pi` 或 `claude-code` 翻译：后端走 `core::exec` headless，argv 含无会话参数、不含 `--bare`、不含会话身份 env，含 `NEEKO_HOOK_SILENT=1`；prompt 完整经 stdin 传入（单测断言）。
- [ ] 选择 `opencode` 翻译：建会话 title 带 `[neeko-translate]` 且权限 deny；原生 id 进静音集合；无论成功/失败/取消均触发 abort 与 DELETE；hook ingest 对静音集合内 id 与 `tr_` id 零投递。
- [ ] OpenCode `OpenCodeAdapter` v1/v2 扫描结果不含 title 以 `[neeko-translate]` 开头的行，包含 `[neeko-translate]` 之后仍带正常前后缀的判断不丢失普通会话。
- [ ] 取消测试：`translation_cancel` 触发在途 run 有界结束（进程 kill 闭包被调用 / session cancel 被调用），`runId` 从在途表移除，后续同 agent 新翻译可正常启动；未知 `runId` cancel 幂等成功。
- [ ] `cargo test` 相关模块通过；`pnpm check:quick` 通过（含 `check_event_constants`、`check_component_size`、`check_workspace_identity`、`check_workspace_session_addressing` 等 19 条护栏）；`pnpm vitest` 相关前端测试（含更新后的 `TranslationView.test.tsx`）全绿。
- [ ] 关键逻辑变异验证：去掉 OpenCode 扫描过滤 / 去掉 `tr_` hook 丢弃 / headless argv 去掉无 session flag 时，对应新增测试变红。

## Out of Scope

- 不改全局 hook 安装配置（不往 `~/.claude/settings.json` 塞配置；只改自家模板与运行期 env，模板更新由启动期既有 `reconcile` 收敛）。
- 不清理用户 `~/.local/share/opencode` 中升级前已产生的旧翻译会话行（只保证新会话不再出现/被扫描收录，不冒险按猜测删用户历史数据）。
- 不为 `gemini`/`qoder`/`codebuddy`/`omp`/`reasonix`/`grok` 新增未核实 flag 的 headless profile（留扩展表接口）。
- 不做后端流式逐 token 上屏（引擎 `TranslationTurn` 本身只消费完整批次结果）。
