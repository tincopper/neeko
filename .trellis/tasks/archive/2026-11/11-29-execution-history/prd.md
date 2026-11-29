# 执行历史：步骤轨迹的稳定身份与分页

## Goal

用户在 Tasks 里派活之后，要能回看「这一步做了什么、结果是什么」。团队域**已经**记录了这件事
（`team_event` 审计 + 任务 `summary` / `artifacts`），但读面有两个硬缺口，导致它既看不全、也
无法被别的界面稳定引用：

1. **事件没有稳定身份**：`MemberEventView` 不带 `id`，前端只能按数组下标认行 —— 翻页、去重、
   「这条我看过了」全都无从谈起。
2. **只有「最近 50 条」这一档**：`MAX_TASK_EVENTS` 之后没有任何继续读的办法，超过 50 步的
   长任务，前面发生的事在 UI 上**永久不可见**。

本任务只解决这两件事：给审计事件稳定身份 + 补 cursor 分页读接口，并让任务详情能翻页看完。

## Non-goals

- **不新增存储**：不建 `work_item_event`、不复制 `team_event` 到 hub。
- **不改状态机语义**：`RunStarted` / `RunSettled` / gates 的行为一律不动。
- **不建第二块看板**：不在 Tasks 详情里复刻团队任务板（红线 17：不维护对方资源的镜像）。
  读面复用团队域已有的读接口，点击仍走既有的任务详情 tab。
- **不做统一时间线**：把 single 的 transcript、team 的事件、hub 的阶段变化合成一条时间线是
  P2（见 `07-26-unified-task-hub/design.md` §14.6）。
- **不做保留/清除策略**：归档与硬清除的语义是 P3。

## Requirements

### R1. 审计事件有稳定身份

`MemberEventView` 增加 `id`（`team_event.id`，`AUTOINCREMENT`，写入顺序即时间顺序）。

- 线上键 `id`（camelCase 与既有字段一致）。
- 稳定：同一条审计在任何一次读取里都是同一个 `id`，不随分页、过滤、重启变化。

### R2. 步骤轨迹可完整回看（cursor 分页）

新增读接口按 `id DESC` 分页，游标是「上一页最旧那条的 id」：

```rust
team_task_events(team_id, task_id, before_id: Option<i64>, limit: Option<usize>)
    -> TaskEventsPage { events: Vec<MemberEventView>, has_more: bool }
```

- `before_id = None` → 最新一页。
- `before_id = Some(id)` → 严格早于该 id 的一页（`id < before_id`）。
- `limit` 缺省 = `MAX_TASK_EVENTS`（50），上限夹到同一常量（不接受「一次要 5000 条」）。
- 只按 `subject = task_id` 过滤：任务永远不是审计的 `actor`，用 `actor OR subject` 只会让
  读者以为有第二种来源。

### R3. 任务详情能翻页

`TeamTaskCenterView` 在 `eventsTruncated` 时给一个「Load earlier steps」按钮：

- 点一次拉上一页并**追加**到已有列表尾部（时间序：最新在前）。
- 拉完（`hasMore = false`）后按钮消失。
- 失败保留已加载的行并显示可重试的错误，不清空列表。

### R4. 兼容

- `TaskDetail` 的既有字段形状不变（只多一个 `id`）。
- `team_member_detail` 的事件同样带上 `id`（同一个视图类型，不造第二个）。
- 既有「最近 50 条 + truncated」行为对不翻页的调用方完全等价。

## Acceptance Criteria

- [x] `MemberEventView` 带 `id`，`team_task_detail` 与 `team_member_detail` 都返回它。
- [x] `team_task_events` 已注册进 `neeko_invoke_handler!`，`before_id` / `limit` 语义与 R2 一致。
- [x] 50 条以上的任务：连点「Load earlier」能读到第 1 条，中途无重复、无遗漏。
- [x] `limit` 超过上限被夹住（不是报错、不是照单全收）。
- [x] 未知任务 / 未知团队返回 `NotFound`，不返回空页冒充「没有历史」。
- [x] `TaskDetail` 与 `MemberDetail` 的既有线上键不漂移（只新增 `id`）。
- [x] 前端：翻页追加、按钮消失、失败保留已加载行三条行为有测试。
- [x] `pnpm check:quick` 通过。

## 交付记录（2026-11-30）

| 期 | 内容 | 提交 |
| --- | --- | --- |
| P1（本任务范围） | 事件稳定 id + cursor 分页 + 详情翻页 | `476245d0` + `ebfb504a`（spec） |
| P2（本任务追加，原计划在 hub 任务） | single 记录可打开原始 transcript（`SessionView.nativeSessionId` + `→` 入口） | `9e86d4a2` |

**为什么 P2 在这里做**：它和 P1 是同一个问题的两面 —— 「一次执行留下什么，从哪里看」。
分成两个任务会让 `SessionView` 的 wire 改动和消费它的入口各缺一半。

**仍然没做（不在本任务）**：
- single 的**步骤轨迹**：live-sessions 只产状态、不产步骤，需要执行域先产出结构化事件。
- single 的**结果**（diff stat / commit 挂到 Review 闸门）。
- `Run / Attempt` 身份分层 + 人工决策（P3，唯一需要迁移的一期）。
- 引用在关闭 / 归档 / 硬清除后的保留策略。

## 已知边界（诚实标注）

- 本任务**不**让 single 档拥有步骤轨迹：live-sessions 只产状态不产步骤，那是 P2。
- 本任务**不**让「从工作项一步跳到某一步」成为可能：team run 的指针是团队，不是任务；
  跨到具体任务仍走「Open team → 点任务卡」两步。统一入口是 P2 的事。
- 事件正文（`detail`）是后端写的短文本，不含模型输出；原始 transcript 在 conversation 域，
  P2 才接。
