# 修复 Agent Chat 会话恢复

## Goal

让 History 和空 Chat 的恢复在历史、agent、model、workspace、native session 之间保持同一地址，避免 lifecycle 竞态、重复恢复、pending event 永久滞留和失败后不可重试。

## Requirements

- 空 Chat 的恢复列表必须先按项目扫描再列举（检索基准仍是单元地址）。

- 恢复采用 prepare → 分页读取历史 → native resume → bind/commit 两阶段流程。
- `useAgentSessionLifecycle` 为 session 身份唯一 owner：generation-aware，旧 silent/resume 结果不能覆盖新 session；过期后端 session 要取消。
- 视图卸载不结束会话：关 tab 才取消；重挂载保留 tab data 的 session 并重新监听，期间丢失的流式输出记为已知限制。
- 恢复 hook 不直接写 `sessionIdRef`；成功绑定必须同时更新 tab data 和 drain pending events。
- 恢复期间禁用重复点击；失败显示错误、保留 target、允许 retry；成功后才清除 target。
- 恢复 target 的 workspace/agent/native id/history 必须属于同一条 ConversationMeta；历史读取失败不建立半成功恢复。
- 不依赖内存 message cache：重启/无 cache 时仍走现有 conversation 分页与 native resume。

## Known limitation

- 视图不可见期间到达的流式事件没有监听者，重挂载后无法回放那段输出；本迭代不引入全局会话事件缓冲层。

## Acceptance Criteria

- [ ] 恢复成功后下一条 prompt 带同一 Neeko session id/native session/workspace。
- [ ] 双击/重复 effect 只产生一次 history read 和一次 resume。
- [ ] history/resume 失败都可见且 target 可 Retry，半初始化 session 被清理。
- [ ] 旧 generation 延迟返回不能覆盖新 agent/session/workspace。
- [ ] resume 前到达的 session_start/config event 在 bind 后被 drain，模型控件不永久 loading。
- [ ] 初始 tab 已有 session 在重挂载时被保留（不 cancel、不新建），关 tab 才取消。
- [ ] 重挂载时 live 快照显示 still running → streaming 指示恢复。
- [ ] 相关 hook、组件、事件序列测试通过。

## Out of scope

- agent 原生存储格式、resume 参数、conversation 扫描机制改造。
- 应用启动自动重放未发送 queue prompt。
