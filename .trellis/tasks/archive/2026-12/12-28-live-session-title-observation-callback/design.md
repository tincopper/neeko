# Design — 实时会话标题观察与回调更新

## 边界

- `conversation` 域拥有会话元数据缓存与扫描；不依赖 `live_sessions`。它暴露一个 observer 端口（`Arc<dyn Fn(&str, &str, &str, TitleSource) + Send + Sync>`）。
- `live_sessions` 域拥有注册表与标题准入；新增纯方法消费观察结果，不反向读 conversation 缓存。
- 组合根 `app/boot.rs` 把两者接线，并在回调触发变更时 `emit_changed`。

## 标题观察

`ConversationManager` 增加 `title_observer: Mutex<Option<TitleObserver>>` 与 `set_title_observer`。扫描/更新路径统一走 cache 写助手：

1. 记下旧有效标题；
2. 写入新 `ConversationMeta`（保留既有 `user_title` / `tags`）；
3. 锁外通知 observer（仅当真标题非空且与旧值不同）。

`build_conversation_meta` 同时返回 `admitted` 候选及其 `TitleSource`；`user_title` 变化（`update_meta`）以 `TitleSource::User` 通知；磁盘索引 hydrate 以标题非占位兜底串推断真标题（`Native`）。

## 实时注册表更新

新增 `Registry::set_title_for_native(agent_id, native_session_id, source, title)`：

- 按 `agent_id + native_session_id` 查 live 条目（含 tabs key）；
- 单会话走 `set_title`（复用 `should_upgrade`）；tabs 走 `report_tab_event(Renamed)`；
- 返回是否变化，由组合根 emit 版本事件。

## Codex 无 env 归属

`AgentDescriptor` 新增数据字段 `hook_process_env: HookProcessEnv::{PtyInherited, SharedDaemon}`（Codex = SharedDaemon）。`project` 在无 `hints.neeko_session_id` 时仅对 SharedDaemon 来源兜底：

1. 先按 `(agent_id, native_session_id)` 找存活条目精确匹配；
2. 否则在 `kind = Terminal`、`agent_id` 匹配、`cwd` 相等、非终态、`native_session_id == None` 的候选中：
   - 唯一候选直接绑定；
   - 多候选按 `last_input_seq`（每次终端用户提交递增，不持久化）取最大且唯一者；
   - 仍歧义返回 None（不猜）。

`SessionEntry` 增加非持久化 `last_input_seq`，`report_terminal_input` 每次提交都记录序号（不触发可见 bump）。绑定后事件走既有 `record_native_session_id` + title/authority 写入链路。

## pi 即时标题

- `neeko-pi-status.ts` 的 `agent_start` 上报携带 `topicOf(ctx)`（之前恒 null）。
- 监听 `session_info_changed`，非子会话且有 name 时以 `title_changed` 语义键上报标题（信息事件，不改状态/轮次）。
- `EVENT_TITLE_CHANGED` 常量落在 `agent/hooks/ingest/event.rs`。

## 兼容/回滚

- 单文件开关：observer 未注册时 `ConversationManager` 行为逐字不变；`HookProcessEnv::PtyInherited` 维持原「无 hint 丢弃」契约。
- `last_input_seq` 不落盘，重启归零只影响歧义消歧的 tie-break，不影响精确匹配。
