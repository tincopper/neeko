# 执行历史 P1 技术设计

## 1. 现状（已核对代码）

| 事实 | 位置 |
| --- | --- |
| 审计表 `team_event(id AUTOINCREMENT, team_id, at, actor, kind, subject, detail)` | `agent/team/store.rs` `v13_to_v14` |
| 读法 `member_events(team_id, member_id, limit)` → `(Vec<Record>, truncated)`，`id DESC`，多读一行判截断 | `store.rs:928` |
| 任务详情的「步骤轨迹」复用它，`subject = task.id` | `view.rs::task_detail`（`:546`） |
| 视图类型 `MemberEventView { at, kind, actor, subject, detail }` —— **没有 id** | `view.rs:347` |
| 读取上界 `MAX_TASK_EVENTS = 50` | `view.rs:339` |
| 前端详情 tab 自持数据，挂载时拉一次 | `TeamTaskCenterView.tsx` |

结论：**数据一直在记，缺的是身份与分页**。所以本任务不改写入面、不改表结构。

## 2. 边界与所有权

- `team_event` 归团队域。hub（work-items）**不**复制它，只通过团队域的读接口拿投影。
- 新增的 `team_task_events` 与 `team_task_detail` 是同一个数据源的两种读法（一个整页、一个
  翻页），**共用同一个视图类型与同一个 store 查询**，不写第二份过滤规则。
- 事件 `id` 是**审计行身份**，不是任务身份，也不是 run 身份。不要拿它当 `TaskRef` 用
  （红线 12：身份不从别的 id 借）。

## 3. 契约

### 3.1 视图（线上）

```rust
pub struct MemberEventView {
    pub id: i64,            // 新增：team_event.id，稳定且单调
    pub at: i64,
    pub kind: String,       // 开集字符串：未知类别原样显示
    pub actor: String,
    pub subject: Option<String>,
    pub detail: Option<String>,
}

pub struct TaskEventsPage {
    pub events: Vec<MemberEventView>,
    pub has_more: bool,     // 还有更早的
}
```

`#[serde(rename_all = "camelCase")]` → 线上 `id` / `at` / `kind` / `actor` / `subject` /
`detail` / `hasMore`。**只新增 `id`**，既有键不漂移。

### 3.2 命令

```rust
#[tauri::command]
pub fn team_task_events(
    state, team_id: String, task_id: String,
    before_id: Option<i64>, limit: Option<usize>,
) -> Result<TaskEventsPage, AppError>
```

- 校验：`team_id` / `task_id` 非空（`require_text` 同款）；任务必须属于该队且存在，否则
  `NotFound` —— **不返回空页**：空页会被读成「这条任务没有历史」，而真实原因是「任务没了」。
- `limit` 夹到 `1..=MAX_TASK_EVENTS`；`None` → `MAX_TASK_EVENTS`。
- 读库 → 必须走阻塞池（红线 3）。`team_task_detail` 的既有命令已经这么做了，照抄。

### 3.3 Store 查询

```rust
pub fn task_events(
    &self, team_id: &str, task_id: &str,
    before_id: Option<i64>, limit: usize,
) -> Result<(Vec<TeamEventRecord>, bool)>
```

SQL：`WHERE team_id = ?1 AND subject = ?2 [AND id < ?3] ORDER BY id DESC LIMIT ?n+1`，
多读一行判 `has_more`（与 `member_events` 同一手法，不额外 `COUNT(*)`）。

**为什么只按 `subject`**：任务不是审计的 `actor`（actor 是成员或 `system`）。`member_events`
用 `actor OR subject` 是因为「别人对我动手」那一列对它成立；对任务不成立，照抄只会多一个
永不命中的条件。

## 4. 前端

| 文件 | 改动 |
| --- | --- |
| `shared/types/team.ts` | `MemberEventView.id`；新增 `TaskEventsPage` |
| `features/agent-team/api/teamApi.ts` | `fetchTaskEvents(teamId, taskId, beforeId?)` |
| `components/TeamTaskCenterView.tsx` | `eventsTruncated` 时给「Load earlier steps」；追加而非替换；`hasMore=false` 后按钮消失 |

状态形状：`detail.events` 是**已加载的累积列表**，`hasMore` 单独一个 state（首次来自
`detail.eventsTruncated`）。翻页只改这两个，不重拉 `detail`（重拉会把用户已加载的部分丢掉）。

代数守卫沿用既有 `loadSeq`：翻页请求也要能被卸载/换任务作废。

## 5. 失败语义

| 场景 | 行为 |
| --- | --- |
| 翻页失败 | 保留已加载行 + 可重试错误条；不清空、不把按钮换成「没有更多」 |
| 任务被删（`NotFound`） | 显示错误原文；不显示「0 条历史」 |
| 同一页重复点 | 按钮 `disabled`（在飞），避免重复追加 |

## 6. 测试

**Rust**

- `store::task_events`：跨页无重复无遗漏（造 120 条，按 50 翻三次，断言并集 = 全集且严格降序）；
  `before_id` 严格小于；`limit` 上界夹取；只按 `subject` 过滤（造一条 `actor = task.id` 的
  噪声行，断言不被取到 —— 钉住「不要照抄 `actor OR subject`」）。
- `view::task_events`：未知任务 → `NotFound`；未知团队 → `NotFound`。
- 序列化：`MemberEventView` 带 `id` 且键为 camelCase（`id` 不是驼峰变形，但 `hasMore` 是）。

**前端**

- `TeamTaskCenterView`：`eventsTruncated` 显示按钮；点击后追加且按 `id` 去重；
  `hasMore=false` 后按钮消失；失败保留已加载行。

## 7. 回滚

纯读面新增：命令、视图字段、前端按钮。回退 = 删这三处，无迁移、无数据影响。
