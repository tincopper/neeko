# Agent Chat Prompt 队列

## Goal

Agent Chat 当前回合执行时用户提交的新 prompt 不应被静默丢弃；它们应保存完整请求快照、按 FIFO 顺序在当前回合完成后发送，并提供可见、可取消、可恢复/失败状态。

## Dependencies

依赖 `12-10-agent-chat-session-restore` 提供 generation-aware session owner/bind API；在其完成前不接入自动 FIFO 消费，避免队列投递到已失效 session。

## Requirements

- 运行中提交非空 prompt 时进入当前 tab 队列，立即显示文本和顺序。
- 队列项保存 prompt、files、skills、model、agent、workspace key 快照；不从未来的 composer 状态重新读取。
- 具备 `multi_turn` 能力且 session 有效时，当前 turn `completed` 后自动发送队首；每条只发送一次。
- stop/stopped、error、disconnect、agent/workspace 切换时队列不静默丢失：暂停或 failed，并显示原因；不自动转投新会话。
- 用户可删除单条队列项；暂停队列可显式继续；发送失败保留失败项和错误。
- 不支持或未知 `multi_turn` 时禁用运行中自动队列入口，保留草稿/提示，不创建假队列。
- 队列消费带有失效 session id 时，后端必须返回 continuation conflict；前端将当前项标记失败并暂停，禁止接受后端静默创建的新会话作为成功续写。
- 切 tab/remount 后同一进程内队列仍可见；应用重启不自动重放未发送 prompt。

## Acceptance Criteria

- [ ] 连续提交三条 prompt 按 FIFO 发送，重复 turn_end/session_done 不重复发送。
- [ ] files/skills/model/agent/workspace 快照断言通过。
- [ ] stop/error/send failure/agent switch/workspace switch 都有保留或失败可见测试。
- [ ] 队列项可以删除，暂停队列可以继续；当前回合 Stop 不自动发送后续 prompt。
- [ ] `multi_turn` Rust/TS capability roundtrip 与 UI 门控测试通过。
- [ ] Rust `agent_stream` 对失效 session continuation 返回 conflict，首轮无 session 仍创建新 session；队列失败路径有回归测试。
- [ ] 相关前端与 Rust 窄测通过。

## Out of scope

- 跨 tab/workspace 共享队列、应用重启重放、后台调度器、新 agent 原生队列协议。
