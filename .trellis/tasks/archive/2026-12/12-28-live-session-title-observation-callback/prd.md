# 实时会话标题观察与回调更新

## Goal

让实时侧栏会话标题不再依赖「某一次 hook 恰好把标题写进注册表」：任何来源观测到的非空会话标题（Codex `session_index.jsonl` / 转录扫描、pi 会话名与会话内容、其他 agent 的转录/AI 标题、hook topic）都通过统一回调写入实时会话注册表；同时补齐 Codex 在共享 app-server daemon 环境下缺少 `NEEKO_SESSION_ID` 的 hook 归属绑定，使会话标题一到就能在左侧会话栏显示。

## Requirements

- 标题观察：`ConversationManager` 在转录扫描 / 磁盘索引 hydrate / 会话标题更新时，标题变化（含首次得到真标题）通过回调通知订阅者（agent_id、native_session_id、title、TitleSource）。
- 回调落点：实时会话注册表按 `(agent_id, native_session_id)` 定位会话并调用既有 `upgrade_title` 规则更新标题；命中后 bump 版本并发前端事件，变更在下一帧快照可见。
- 不覆盖更强来源：用户改名（`User`）与更强的已有标题不被弱来源覆盖；相同标题重复上报零写入、不 bump。
- Codex 归属：在 `AgentDescriptor` 数据声明 Codex hook 由共享 daemon 拉起（不继承 PTY 的 `NEEKO_SESSION_ID`）；`live_sessions::wiring::hooks` 对这类来源允许按 native_session_id 精确匹配，或在同 `(agent_id, cwd)` 的未绑定存活终端中做唯一/最近用户输入消歧绑定；歧义时不得乱绑。
- pi 即时标题：pi 模板在 `agent_start` 携带 `topicOf(ctx)`，并监听 `session_info_changed` 上报标题变更（不改变状态）；Claude/Codebuddy/Qoder/Codex 等已有事件继续复用。
- 既有可见性判据不变：侧栏仍只列 `hasUserInput && isNamedSession`；标题到达后立即满足命名条件。
- 不引入磁盘轮询或 LLM 生成标题。

## Acceptance Criteria

- [ ] `ConversationManager` 扫描得到新标题 / 标题变更时为已绑定 live session 推标题，扫描同一批文件幂等。
- [ ] Codex 无 `neeko_session_id` 的 hook 能绑定到同 cwd 唯一存活 Codex 终端，写入 `native_session_id` 与标题、置位 `has_user_input`，后续事件按 native id 精确路由。
- [ ] 多个同 cwd 未绑定 Codex 终端时按最近用户输入消歧；无输入记录且歧义时丢弃，不串台。
- [ ] pi `agent_start` 的首条提示词（topic）与 `session_info_changed`（改名）立即上报标题；模板契约测试覆盖锚点。
- [ ] 用户改名（User）与更强标题不被回调覆盖；重复标题不 bump。
- [ ] 相关单测通过，`pnpm check:quick` 通过；spec 同步。
