# T5 真机验收与回归记录（AC1–AC8）

> 日期：2026-12-21 · 环境：macOS arm64 · opencode `v2.1.4`（`/Users/tomgs/.opencode/bin/opencode`）
> 真机采集证据：`research/acceptance-assets/posts.jsonl`（7 条实际模板 POST，全部 `token_ok=true`）
> 接收端脚本：`research/acceptance-assets/capture_server.py`
> 自动化回归基线：`live_sessions` 265 passed · `agent::hooks::templates` 17 passed · `agent::builtin` 16 passed · `agent::manager` 46 passed

---

## 1. 真机隔离环境

- 隔离目录：`/private/var/folders/xr/vtvqn1fs6jzdzr4r5wmpwkhw0000gn/T/opencode/accept-run-1`
  （`HOME`、`XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_STATE_HOME` / `XDG_CACHE_HOME` 全部隔离；
  未触碰真实 `~/.config/opencode` 与真实共享 service PID 23970）。
- 模板：复制**实际** `src-tauri/src/agent/hooks/templates/neeko-opencode-status-v2.js` 到
  `$ROOT/config/opencode/plugins/neeko-status.js`（opencode 日志确认 watcher 加载该插件）。
- 坐标：mock 接收端绑定 `127.0.0.1` 随机端口 + token，写入
  `$ROOT/home/.neeko/agent-hooks/endpoints/accept.env` —— 验证模板默认坐标目录发现路径（非单文件覆盖）。
- 启动：隔离 tmux（socket `neeko-accept`）内执行
  `env -i ... NEEKO_SESSION_ID=accept-pty-1 NEEKO_PROJECT_ID=accept-project opencode --standalone`。
- 进程树（真机确认）：`opencode --standalone` → `opencode serve --stdio --port 0`
  （私有 server 继承 PTY env，未连共享 service）。
- `opencode --help` 实际输出列出 `--standalone`（T3 help 探测的真实输入）。

---

## 2. 真机采集事件（`research/acceptance-assets/posts.jsonl`）

所有 7 条 POST 均为 `POST /hook/opencode`、`token_ok=true`、`cwd` = 隔离 `work` 目录、
`hints.neeko_session_id="accept-pty-1"`、`hints.project_id="accept-project"`：

| 时间（UTC） | `event` | `agent_session_id` | `title` | 触发操作 |
| --- | --- | --- | --- | --- |
| 04:29:49.412Z | `turn_started` | `ses_d69231857ffeJ8BFqfu3Ssp6EY`（tab1） | `null` | `C-x n` 新 tab，输入 `hello` + Enter |
| 04:29:50.233Z | `session_viewed` | `ses_d69231857ffeJ8BFqfu3Ssp6EY`（tab1） | `null` | tab1 idle 已读回执（模型额度报错后进入 idle） |
| 04:30:39.051Z | `session_renamed` | `ses_d69231857ffeJ8BFqfu3Ssp6EY`（tab1） | `ManualTitle` | `C-x l` → `C-r` 手动改名 `ManualTitle` + Enter |
| 04:30:50.047Z | `turn_started` | `ses_d69222b74ffe5XSf1znGJjsZvo`（tab2） | `null` | `C-x n` 新 tab，输入 `world` + Enter；随后 `M-Up` 切回 tab1 |
| 04:30:58.063Z | `session_viewed` | `ses_d69222b74ffe5XSf1znGJjsZvo`（tab2） | `null` | `M-Down` 切回未读完成的 tab2 |
| 04:31:15.917Z | `session_deleted` | `ses_d69222b74ffe5XSf1znGJjsZvo`（tab2） | `null` | `C-x l` → `Down` → `C-d` → `C-d` 删后台 tab |
| 04:31:23.229Z | `session_deleted` | `ses_d69231857ffeJ8BFqfu3Ssp6EY`（tab1） | `null` | `C-x l` → `C-d` → `C-d` 删最后一个 tab |

补充真机观察：

- tabs.json 在 tab1 改名后为 `[{"sessionID": "...Ssp6EY","title":"ManualTitle"}]`；开 tab2 后为两条
  （`ManualTitle`、`New session`）；删 tab2 后剩 tab1；删 tab1 后 `[]`，TUI 显示 `No sessions available`。
- tab2 在后台期间未收到 `session_viewed`；`M-Down` 切回 tab2 才触发（04:30:58.063Z）。
- 切回已读的 tab1 无任何新事件（POST 总数保持 5）—— R4 已记录的实测限制。

---

## 3. AC1–AC8 对照

| AC | 结论 | 可复核证据 |
| --- | --- | --- |
| AC1 | ✅（模型成功分支以 §4 替代证据补齐） | 真机：`--standalone` 私有 server 继承 env → 实际模板 POST 携带 `hints.neeko_session_id=accept-pty-1`（精确归属），`turn_started` / `session_viewed` / `session_renamed` 到达；手动改名 `ManualTitle` 触发 `session_renamed`。后端行/标题投影：`tab_event_keys_route_viewed_renamed_and_deleted`、`viewed_creates_unknown_tab_switches_active_and_updates_projection`、`authoritative_tab_updates_target_tab_and_aggregates_line_state`。 |
| AC2 | ✅ | 真机：同进程两个 tab（`ses_d69231…` / `ses_d69222…`）上报同一行 `hints.neeko_session_id=accept-pty-1`；tab2 `turn_started` 切走后在后台，`session_viewed(tab2)` 仅在切回 tab2 时到达；切已读 tab 无事件（已知限制）。单行聚合：行身份仍是 PTY `session_id`，`tabs` 为行内集合，`live_sessions/view.rs` 与前端零改动；后端 `tab_event_keys_route_viewed_renamed_and_deleted`、`tab_invariants_hold_across_all_tab_operations`、`authoritative_tab_updates_target_tab_and_aggregates_line_state`。 |
| AC3 | ✅（真机成功完成分支见 §4） | 自动化：`background_tab_completion_does_not_steal_title_or_active`、`tabs_mode_authoritative_signals_route_to_target_tab`（`turn_completed`/审批/失败不改 active、不推进行级轮次）、`authoritative_tab_turn_count_and_updated_at_follow_row_projection`、`report_in_tabs_mode_cannot_bypass_line_projection`；聚合纯函数 `aggregate_states_priority_matrix_is_total_and_order_independent`、`aggregate_states_preserves_single_and_uniform_terminal_sets`、`aggregate_states_representative_triples`。真机后台阶段：tab2 在后台期间无 `session_viewed`（不抢 active）。 |
| AC4 | ✅ | 真机：`session_renamed`（04:30:39.051Z，`title="ManualTitle"`，目标 tab1）；模板分支保留本地 `sessionTitles` 更新与 `post("session_renamed")`（契约测试断言分支体内）。后端：`renamed_updates_target_tab_without_changing_active`、`renamed_prompt_names_only_once_and_weak_source_does_not_overwrite`、`tab_event_keys_route_viewed_renamed_and_deleted`。 |
| AC5 | ✅ | 真机：后台 tab2 的 `session_deleted`（04:31:15.917Z）→ tabs.json 仅剩 tab1（active 不变）；最后 tab1 的 `session_deleted`（04:31:23.229Z）→ tabs.json 清空、`No sessions available`。模板分支保留 `sessionDirs.delete` + `post("session_deleted")`。后端：`deleted_non_active_keeps_active_and_title`、`deleted_active_picks_most_recent_tab_with_native_id_tiebreak`、`deleted_last_tab_resets_placeholder_projection_but_keeps_user_title`、`user_title_survives_tab_switch_rename_and_delete`；无 tab 非 User 行回 Placeholder/空标题（不再列出由未改动的 `isListedSession` 决定），User 行标题保留。 |
| AC6 | ✅ | `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions` → **265 passed**（既有单会话 / 纯 shell / chat 测试断言未改预期）；`git diff --name-only \| rg '^(src/\|src-tauri/src/live_sessions/view\.rs)'` 无输出（前端与 `view.rs` 零改动）；`agent::hooks::templates` **17 passed**（含 V1 冻结钉子）。 |
| AC7 | N/A | Q4 决策：只做 A（`--standalone` 注入 + 版本探测），未实现 B（cwd 唯一兜底），无歧义绑定分支与审计日志需求。手敲不带 `--standalone` 时连接共享 service、读不到 PTY env → `hints.neeko_session_id=null` → `attributed_session` 丢弃不误绑（`unattributed_report_is_ignored_even_with_matching_cwd`、`unattributed_tab_event_is_dropped_without_entering_tab_mode`）。 |
| AC8 | ✅ | 旧版无 `--standalone` / 探测失败不注入：`agent::manager` **46 passed**（`probed_flags_are_not_injected_for_legacy_opencode`、`failed_or_empty_probe_output_degrades_without_injection`、`ensure_probed_flags_with_probes_only_once_per_manager` 等）。无新事件退化为单会话路径：`single_session_path_never_enters_tab_mode_without_tab_events`、`tabs_informational_event_cannot_bypass_line_projection`。真机 fail-open：隔离 TUI 设 `NEEKO_AGENT_HOOK_ENDPOINT` 指向不可达端口 `127.0.0.1:1` 正常启动并常驻（`pane_dead=0`），发送 `ping` 后正常创建会话并返回 `Build · Big Pickle · 1.0s`，无报错/阻塞；模板锚点 `REPORT_TIMEOUT_MS = 800`、`AbortSignal.timeout(REPORT_TIMEOUT_MS)`、`Promise.allSettled`、处理器 `try/catch`。 |

---

## 4. 真机限制与替代证据（诚实记录）

本次真机启动的隔离 opencode 中，Big Pickle 免费模型当日额度已用尽（opencode 日志
`AI.Error: Free usage limit reached`），因此 `session.execution.succeeded` 与 AI 自动命名
未在本次真机产生（仅产生 `turn_started`、idle 后的 `session_viewed`）。替代证据：

- `turn_completed` 模板分支：`opencode_v2_template_reports_tab_lifecycle_events` 在
  `session.execution.succeeded` 分支体内断言 `post("turn_completed"`；T1 真实探针日志
  `research/spike-assets/probe-run2.log` 记录 3 次真实 `session.execution.succeeded`
  （03:15:14.082Z 等）与自动命名 `session.renamed`（03:15:12.867Z `title="Greeting"` 等）。
- AI 自动 `session.renamed` 同样由该真实探针日志覆盖；手动改名的 `session_renamed`
  （`title="ManualTitle"`）已由本次真机 + 实际模板验证。
- `session.viewed` 的 `title` 在真机为 `null`（与 spike 一致）；后端缺省 title 不覆盖已有标题、
  不查缓存由 `session_viewed_without_title_keeps_existing_title_and_skips_cache` 验证。
- 真实共享 service（PID 23970）在验收全程保持运行且未被隔离环境操作；验收结束后仅清理
  隔离 tmux / mock server。

---

## 5. 复现命令摘要

```bash
ROOT=/private/var/folders/xr/vtvqn1fs6jzdzr4r5wmpwkhw0000gn/T/opencode/accept-run-1
TASK=.trellis/tasks/12-21-opencode-multi-tab-live-sessions
mkdir -p "$ROOT"/{home,config/opencode/plugins,data,state,cache,work,capture}
mkdir -p "$ROOT/home/.neeko/agent-hooks/endpoints"
cp src-tauri/src/agent/hooks/templates/neeko-opencode-status-v2.js \
   "$ROOT/config/opencode/plugins/neeko-status.js"
printf '{"$schema":"https://opencode.ai/config.json"}\n' > "$ROOT/config/opencode/opencode.json"
nohup python3 "$TASK/research/acceptance-assets/capture_server.py" --root "$ROOT/capture" \
   > "$ROOT/capture/server.log" 2>&1 &
cp "$ROOT/capture/endpoint.env" "$ROOT/home/.neeko/agent-hooks/endpoints/accept.env"

tmux -L neeko-accept new-session -d -s accept -x 140 -y 45 -c "$ROOT/work" \
  "env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin:/Users/tomgs/.opencode/bin \
   HOME=$ROOT/home XDG_CONFIG_HOME=$ROOT/config XDG_DATA_HOME=$ROOT/data \
   XDG_STATE_HOME=$ROOT/state XDG_CACHE_HOME=$ROOT/cache \
   TERM=screen-256color LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 \
   OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 \
   NEEKO_SESSION_ID=accept-pty-1 NEEKO_PROJECT_ID=accept-project \
   /Users/tomgs/.opencode/bin/opencode --standalone"

# 按键序列（tmux send-keys）：
#   C-x n → hello + Enter → C-x l → C-r → C-u → ManualTitle + Enter
#   C-x n → world + Enter → M-Up →（后台）→ M-Down（session_viewed）→ M-Up（已读 tab 无事件）
#   C-x l → Down → C-d → C-d（删 tab2）→ C-x l → C-d → C-d（删 tab1）
```

---

## 6. 验收结论

AC1–AC6、AC8 通过（AC1/AC3 的「模型成功完成一轮」真机分支受免费额度限制，按 §4 以契约测试 +
T1 真实探针日志覆盖）；AC7 按 Q4 决策记 N/A。自动化回归全绿、真机事件采集与 fail-open 验证完成。
