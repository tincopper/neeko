# Implement · Histor 团队成员打标与红线 4 取证

## 1. 后端：打标（命令层求交）

- [x] **Red** `conversation/types.rs` 纯函数用例：成对命中 / 同 id 异 agent 不命中 / 空集合不改
- [x] **Green** `ConversationMeta.team_member`（`#[serde(default)]`）+ `mark_team_member_sessions`
- [x] **Green** `list_conversations`：页取回后在命令层向 `TeamManager` 要
      `(agentId, nativeSessionId)` 集合并填标；三处结构体字面量补 `team_member: false`

验收：`cargo test --lib conversation`（273 passed）

## 2. 前端：拆组 + 行内标记

- [x] **Red** `utils/__tests__/partitionTeamMembers.test.ts`：拆分保序 / 空集合逐项相同 /
      缺失字段按普通会话 / 拆分后不参与日期分桶
- [x] **Green** `groupByDate.ts` 增加 `partitionTeamMembers` + 分组 key/label 常量
- [x] **Green** `ConversationList` 对 `mine` 照旧分组，末尾追加 `Team members`
- [x] **Green** `ConversationItem` 行内 `Team` 标记（`aria-label`）
- [x] **Green** `shared/types/session.ts` 的 `ConversationMeta` 加 `teamMember?: boolean`

验收：`pnpm exec vitest run src/features/conversation`（16 passed）

## 3. 红线 4 取证

- [x] `a_member_detail_never_carries_a_transcript`：上界填充后 < 2MB + **线上键集恰好六个**

验收：`cargo test --lib agent::team::view`（36 passed）

## 4. 3.5 判决（不做代码）

- [x] 判决写进父任务 implement.md 的 3.5 段：`neeko-team` skill 被
      `identity/preamble.rs`（角色 preamble 进 argv，工具名从 `TOOLS` 派生）取代；
      不再当成欠账，理由与红线 14 的关系写清

## 5. 收尾

- [x] `pnpm check:quick`（收尾一次）
- [x] spec 同步（对话历史域：成员会话的标记来自命令层求交，不在扫描期）
- [x] `add_session` + 归档
