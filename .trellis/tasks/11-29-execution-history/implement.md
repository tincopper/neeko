# 执行历史 P1 实施计划

## 实施原则

- **只加读面**：不改 `team_event` 写入、不改表结构、不改状态机。
- **判据单一**：分页过滤只有 `store::task_events` 一处；`view` 只做校验与投影。
- **测试先行**：每条契约先写会红的用例，再写实现。
- **不造第二份数据**：hub 不存事件，前端不缓存跨挂载。

## Phase 0：准备

- [x] 复核 `team_event` 表结构（`id` 是否 AUTOINCREMENT、是否有 `(team_id, id)` 索引）
- [x] 确认 `team_task_detail` 命令的阻塞池写法（新命令照抄，不另立机制）
- [x] 读 `MAX_TASK_EVENTS` 的现有消费点，确认新增分页不改旧行为

## Phase 1：后端稳定身份 + 分页

### 1.1 先写失败测试

- [x] `store::task_events` 跨页无重复无遗漏（120 条 / 每页 50 / 翻三次）
- [x] `before_id` 严格小于（边界：等于最旧那条 → 不含它）
- [x] `limit` 夹到 `1..=MAX_TASK_EVENTS`
- [x] 只按 `subject` 过滤（`actor = task_id` 的噪声行不得出现）
- [x] `view::task_events` 未知任务 / 未知团队 → `NotFound`
- [x] `MemberEventView` 序列化带 `id`，既有键不漂移

### 1.2 最小实现

- [x] `store.rs`：`task_events(team_id, task_id, before_id, limit) -> (Vec<Record>, bool)`
- [x] `view.rs`：`MemberEventView` 加 `id`；`task_events` 投影 + `TaskEventsPage`
- [x] `commands.rs`：`team_task_events`（校验 → 阻塞池 → view）
- [x] `lib.rs`：注册命令
- [x] `member_events` 的投影同步填 `id`（同一视图类型）

### 1.3 验证

- [x] `cargo test --lib agent::team`
- [x] `cargo clippy --all-targets -- -D warnings`
- [x] 变异验证：把 `subject` 过滤改回 `actor OR subject` / 去掉 `id < before` / 去掉多读一行，
      新增测试必须转红

## Phase 2：前端翻页

### 2.1 先写失败测试

- [x] `eventsTruncated = true` 时渲染「Load earlier steps」
- [x] 点击后追加（旧行仍在、新行在尾），按 `id` 去重
- [x] `hasMore = false` 后按钮消失
- [x] 翻页失败：保留已加载行 + 错误可见 + 可重试

### 2.2 最小实现

- [x] `shared/types/team.ts`：`MemberEventView.id`、`TaskEventsPage`
- [x] `teamApi.ts`：`fetchTaskEvents`
- [x] `TeamTaskCenterView`：`hasMore` state + 追加合并 + 按钮
- [x] 代数守卫：翻页请求同样受 `loadSeq` 作废

### 2.3 验证

- [x] `pnpm vitest run src/features/agent-team`
- [x] `pnpm check:quick`

## Phase 3：文档

- [x] `.trellis/spec/backend/team-domain.md` 补「步骤轨迹的读面与分页」一节
- [x] `07-26-unified-task-hub/design.md` §14.6 把 P1 标为已完成，并写清 P2 的入口边界

## 完成判据

- [x] PRD 的 Acceptance Criteria 全部勾选
- [x] `pnpm check:quick` 全绿 + `cargo test --lib agent::team` 全绿
- [x] 无新增表、无迁移、无状态机行为变化

## 收尾记录（2026-11-30）

**P1（本任务原定范围）已完成**：`team_task_events` + `MemberEventView.id` + 详情翻页。
**P2（追加）已完成**：`SessionView.nativeSessionId` 上 wire + single 记录的原始 transcript 入口。

**验收**：`cargo test --lib agent::team` 523 通过、`cargo test --lib live_sessions` 150 通过、
前端 work-items + agent-team + wrappers 942 通过、`pnpm check:quick` 26 条护栏全通过。

**变异验证**（三处都被抓）：`subject` → `actor OR subject`、`id <` → `id <=`、
`has_more` 恒 `false`。

**明确未做**：single 的步骤轨迹与结果（需要执行域先产结构化事件）、`Run/Attempt` 分层与
人工决策（P3，需迁移）、关闭/归档/硬清除的保留策略。
