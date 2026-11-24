# PRD · Histor 团队成员打标与红线 4 取证

> 父任务：`10-30-multi-agent-orchestration`（关闭 3.3 遗留 / 3.4 / 3.5）。
> 相关要求：R5.2（transcript 默认不上行）、约束红线 4、design §7.4、implement 3.3-3.5。

## Goal

1. **3.4 Histor**：团队成员的会话在 History 里**可见**，但不与用户自己的会话**混排** ——
   今天它们完全靠「有没有标题」这类通用判据混在同一个按日期分组的列表里，看不出归属。
2. **3.3 遗留**：给「成员详情永不带 transcript」补上红线 4 的**取证**（构造超大成员会话，
   断言单次 IPC 载荷 ≤ 2MB）。
3. **3.5 判决**：`neeko-team` skill 部署被 `identity/preamble.rs`（角色 preamble 进 argv）
   取代 —— 把判决写进父任务的 implement 清单，不再当成欠账。

## 要求

- **R1 归属可判定且在正确的一层**：会话与成员的求交用**原生会话 id**（`agent_id` +
  `native_session_id`）。前端 `SessionView` 不暴露它（注册表内部有，是刻意的），
  所以在**命令层**（组合根）把团队成员的 `(agentId, agentSessionId)` 标到会话清单上。
  会话域不认识团队域：标记由命令层算好传给前端。
- **R2 不混排**：团队成员的会话进一个独立分组（`Team members`），用户在 History 里仍能
  看到并打开它们；空集合时列表与今天**逐字节一致**。
- **R3 行内可见**：每一行有可见标记（文字 `Team`），不靠颜色 / 只靠 hover（红线 14 同族）。
- **R4 红线 4**：`team_member_detail` 的载荷不随成员会话大小增长 —— 用超大 fixture 断言
  ≤ 2MB，并断言载荷里没有消息正文。

## Acceptance Criteria

- [x] AC1 后端：`list_conversations` 的每条带 `teamMember: bool`；用例覆盖「成员的原生会话被标」
      与「普通会话不被标」
- [x] AC2 前端：团队成员的会话出现在独立分组 `Team members`，且**不**出现在按日期分组里；
      空集合时输出与今天一致（回归锚点）
- [x] AC3 前端：行内有可见 `Team` 标记（`aria-label` 带归属）
- [x] AC4 红线 4 用例：超大成员会话下 `member_detail` 序列化 ≤ 2MB 且不含正文
- [x] AC5 `pnpm check:quick` 绿；`cargo test agent::team` 绿

## Non-goals

- ❌ 为**已关闭团队**的成员会话补持久归属（需要归属列；成员行里已有 `agent_session_id`，
  关闭后仍可标记 —— 这个边界在 design 里写清）
- ❌ 在 History 里展示成员的六态 / 租约（那是花名册的事）
- ❌ 部署 `neeko-team` skill（见 3.5 判决）