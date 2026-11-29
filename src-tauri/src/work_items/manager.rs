//! 工作项域业务规则 —— 阶段流转合法性、时间戳推进、执行记录。
//!
//! # 同步 API（不是疏漏）
//!
//! 本地工作项落 SQLite，每个操作都是「一行读 / 一行写」的短事务。做成 `async` 只会把
//! 一次微秒级的同步调用塞进异步状态机，再逼调用方决定要不要 `spawn_blocking`（红线 3 的
//! 无意义形态）。真正需要阻塞池的是**长 I/O**（git、PTY、ssh），不是本地库。
//!
//! # 时间戳由「注入」而非「现取」
//!
//! 每条写路径都有一个私有 `*_at` 变体：公开方法用 [`now_millis`]，测试传自己的时钟。
//! 这让「`update` 必须推进 `updated_at`」这条断言不需要 `sleep`（sleep 会让这类测试
//! 在 CI 上又慢又偶发红）。
//!
//! # 错误口径
//!
//! 返回 [`AppError`]（同 `agent/team/manager.rs`）：业务拒绝是 `InvalidInput` / `NotFound`，
//! 库错误经 `From<anyhow::Error>` 落成 `Unknown`。**不要**在这一层 `unwrap` 任何东西 ——
//! 本域没有必需的不变量（`Now` 取不到时间也只会退化成 0）。

use crate::common::error::AppError;
use crate::work_items::store::WorkItemStore;
use crate::work_items::types::{
    truncate_label, CreateWorkItem, NewRun, Priority, RunSnapshot, RunState, StageDriver,
    StagePlan, UpdateWorkItem, WorkItem, WorkItemRun,
};

/// 驱动阶段机的执行事件（design §13）。
///
/// 只有两类，因为执行域只确知两件事：**一条执行真的起来了**、**它不再跑了**。
/// 「活干完了没有」不是执行域能回答的（agent 会话到终态 ≠ 工作完成），所以没有 `RunSucceeded`
/// —— 那一步永远是闸门阶段上的人手确认。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StageEvent {
    /// 一条 `WorkItemRun` 落库（终端 / 团队真的起来了）。
    RunStarted,
    /// run 快照进终态（`done` / `failed` / `unknown`）。
    RunSettled,
}

impl StageEvent {
    /// 事件对应的 [`StageDriver`]（两边词表必须一一对应，测试钉住）。
    const fn driver(self) -> StageDriver {
        match self {
            Self::RunStarted => StageDriver::RunStarted,
            Self::RunSettled => StageDriver::RunSettled,
        }
    }
}

/// 工作项管理器：本域**唯一**的写入口。
pub struct WorkItemManager {
    store: WorkItemStore,
}

impl WorkItemManager {
    /// 包装一个 store。
    ///
    /// 与 [`WorkItemStore::with_pool`] 同一条前置条件：调用方必须已在这个池上跑过迁移链。
    #[must_use]
    pub const fn with_store(store: WorkItemStore) -> Self {
        Self { store }
    }

    /// 共享库（供组合根与测试）。
    #[must_use]
    pub const fn store(&self) -> &WorkItemStore {
        &self.store
    }

    /// 阶段轨（**唯一来源**）：`create` 的缺省阶段、`create` / `transition` 的合法性判定、
    /// 以及 `work_item_stage_plan` 这条命令读的都是它。
    ///
    /// 做成关了 manager 的关联函数而不是各调用点自己 `StagePlan::default()`：阶段轨将来
    /// 可配置（design §4.5 的 "Configure stages"），到那天只有这里需要长出血肉。
    /// 各写各的，就会出现「面板显示 5 个阶段、后端只认 4 个」。
    #[must_use]
    pub fn stage_plan() -> StagePlan {
        StagePlan::default()
    }

    // ═══════════════════════════════════════════════════════════════════
    // 读
    // ═══════════════════════════════════════════════════════════════════

    /// 一个项目的工作项（最近改过的在前）。
    pub fn list(&self, project_id: &str) -> Result<Vec<WorkItem>, AppError> {
        Ok(self.store.list(project_id)?)
    }

    /// 一个工作项（详情面板 / 跳转用）。
    pub fn get(&self, id: &str) -> Result<WorkItem, AppError> {
        self.require(id)
    }

    /// 一个工作项的执行记录（最新一条在前）。
    ///
    /// **不校验父项存在**：空列表就是「没有执行记录」的正确答案，而父项是否还在由
    /// `list` / `get` 负责回答。为一次已删除工作项弹 `NotFound` 只会让详情面板在删除的
    /// 同帧里多一条无意义的错误 toast。
    pub fn runs(&self, work_item_id: &str) -> Result<Vec<WorkItemRun>, AppError> {
        Ok(self.store.list_runs(work_item_id)?)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 写（公开入口 → 注入时间的私有实现）
    // ═══════════════════════════════════════════════════════════════════

    /// 新建一条工作项。
    ///
    /// 拒绝：空标题（trim 后）、未知 stage、未知 priority、空 project_id。
    pub fn create(&self, input: CreateWorkItem) -> Result<WorkItem, AppError> {
        self.create_at(input, now_millis())
    }

    fn create_at(&self, input: CreateWorkItem, now: i64) -> Result<WorkItem, AppError> {
        let project_id = input.project_id.trim().to_owned();
        if project_id.is_empty() {
            return Err(AppError::InvalidInput(
                "`project_id` must not be empty".to_owned(),
            ));
        }
        let title = input.title.trim().to_owned();
        if title.is_empty() {
            return Err(AppError::InvalidInput(
                "`title` must not be empty".to_owned(),
            ));
        }

        let plan = Self::stage_plan();
        let stage = match input.stage {
            Some(raw) => Self::require_stage(&plan, raw.trim())?,
            None => plan.initial_stage(),
        };

        let item = WorkItem {
            id: new_work_item_id(),
            project_id,
            title,
            // 正文不 trim：markdown 的首行缩进 / 尾部空行都是有意义的输入。
            body: input.body.unwrap_or_default(),
            stage,
            priority: parse_priority(input.priority.as_deref())?,
            labels: normalize_labels(input.labels.unwrap_or_default()),
            assignee: input.assignee.and_then(non_empty),
            created_at: now,
            updated_at: now,
        };
        self.store.insert(&item)?;
        Ok(item)
    }

    /// 改字段（**不能**改 stage，那是 [`Self::transition`] 的活）。
    pub fn update(&self, input: UpdateWorkItem) -> Result<WorkItem, AppError> {
        self.update_at(input, now_millis())
    }

    fn update_at(&self, input: UpdateWorkItem, now: i64) -> Result<WorkItem, AppError> {
        let mut item = self.require(&input.id)?;

        if let Some(raw) = input.title {
            let title = raw.trim().to_owned();
            if title.is_empty() {
                return Err(AppError::InvalidInput(
                    "`title` must not be empty".to_owned(),
                ));
            }
            item.title = title;
        }
        if let Some(body) = input.body {
            item.body = body;
        }
        if let Some(raw) = input.priority {
            item.priority = parse_priority(Some(raw.as_str()))?;
        }
        if let Some(labels) = input.labels {
            item.labels = normalize_labels(labels);
        }
        if let Some(assignee) = input.assignee {
            // 空串 = 清空（见 [`UpdateWorkItem`] 的清除语义）。
            item.assignee = non_empty(assignee);
        }

        item.updated_at = now;
        if !self.store.update(&item)? {
            // 读到了又写不到 = 期间被删（或库被换掉）。如实报 NotFound，不假装保存成功。
            return Err(AppError::NotFound(format!(
                "work item `{}` disappeared before it could be updated",
                item.id
            )));
        }
        Ok(item)
    }

    /// 走一步阶段流转（**唯一**能改 stage 的入口）。
    ///
    /// 拒绝：未知目标 stage、跨阶段直跳、原地不动。消息里带当前 stage 与合法目标集合 ——
    /// 前端可以直接把它渲染成「你只能去 Ready / Review」。
    pub fn transition(&self, id: &str, to: &str) -> Result<WorkItem, AppError> {
        self.transition_at(id, to, now_millis())
    }

    fn transition_at(&self, id: &str, to: &str, now: i64) -> Result<WorkItem, AppError> {
        let mut item = self.require(id)?;
        let plan = Self::stage_plan();
        let to = to.trim();
        if !plan.can_transition(&item.stage, to) {
            return Err(AppError::InvalidInput(format!(
                "work item `{id}` cannot move from `{}` to `{to}` (allowed: {})",
                item.stage,
                render_targets(&plan, &item.stage)
            )));
        }

        item.stage = to.to_owned();
        item.updated_at = now;
        if !self.store.update(&item)? {
            return Err(AppError::NotFound(format!(
                "work item `{id}` disappeared before it could transition"
            )));
        }
        Ok(item)
    }

    /// 删除一条工作项（它的执行记录靠外键 CASCADE 一起消失）。
    pub fn delete(&self, id: &str) -> Result<(), AppError> {
        if self.store.delete(id)? {
            Ok(())
        } else {
            Err(AppError::NotFound(format!(
                "work item `{id}` is not stored"
            )))
        }
    }

    /// 记一条执行记录（`WorkItemRun`）。
    ///
    /// 本期无命令暴露：写入方是 `run-single`（design §8.1）。读取面（列表徽标 + 跳转）
    /// 已经上线，所以这条形状先定下来，`run-single` 落地时只接线、不改表。
    pub fn record_run(&self, input: NewRun) -> Result<WorkItemRun, AppError> {
        self.record_run_at(input, now_millis())
    }

    /// 一条执行记录（按 run id）。
    ///
    /// 与 [`Self::runs`] 的分工：那条是「这个工作项派过几次活」（列表读面），本方法是
    /// 「这条记录现在指向哪里」（刷新一条 team 快照的前置读）。
    pub fn run(&self, run_id: &str) -> Result<WorkItemRun, AppError> {
        self.store
            .get_run(run_id)?
            .ok_or_else(|| AppError::NotFound(format!("run `{run_id}` is not stored")))
    }

    /// 刷新一条执行记录的**快照**（team 刷新路径的唯一写入口）。
    ///
    /// # 只写快照，不写身份
    ///
    /// `mode` / `ref` / `created_at` 由创建时固定（见 `store::update_run_snapshot`）。
    /// 刷新时改它们就是把「一条 single 记录」变成「一条 team 记录」，而那种改写会让
    /// 详情面板的档位徽标与跳转目标互相矛盾。
    ///
    /// # 判据归属
    ///
    /// `state` / `label` 由**调用方**算（当前唯一调用方是 app 组合根的 team 刷新：它向
    /// 团队域读任务计数）。本域**不**认识 `TeamTask`，也不在这里写第二套完成判定。
    pub fn refresh_run(
        &self,
        run_id: &str,
        state: RunState,
        label: &str,
    ) -> Result<WorkItemRun, AppError> {
        self.refresh_run_at(run_id, state, label, now_millis())
    }

    fn refresh_run_at(
        &self,
        run_id: &str,
        state: RunState,
        label: &str,
        now: i64,
    ) -> Result<WorkItemRun, AppError> {
        let mut run = self.run(run_id)?;
        // 先记下旧状态：状态机的触发条件是「**首次**进入一次结束」，重复刷新不得反复推进阶段。
        let previous = run.snapshot.state;

        // 先推进阶段，**再**写快照。顺序不能交换：推进失败时快照仍是未结束态，下一轮刷新
        // 还会满足「首次结束」条件而重试；反过来写（先落快照）会让那一步永久丢失 ——
        // 快照已经说「结束了」，而「首次」这个判据再也不会成立。
        if !settles_the_run(previous) && settles_the_run(state) {
            self.advance_item(&run.work_item_id, StageEvent::RunSettled, now)?;
        }

        run.snapshot = RunSnapshot {
            state,
            // 与 store 的截断同一个函数：返回给调用方的对象必须与落库的那一行逐字相同。
            label: truncate_label(label),
            captured_at: now,
        };
        if !self.store.update_run_snapshot(&run)? {
            // 读到了又写不到 = 期间被删（或工作项被删后 CASCADE 了）。如实报 NotFound。
            return Err(AppError::NotFound(format!(
                "run `{run_id}` disappeared before its snapshot could be refreshed"
            )));
        }
        Ok(run)
    }

    fn record_run_at(&self, input: NewRun, now: i64) -> Result<WorkItemRun, AppError> {
        // 先问父项：直接插会让外键报错，而「work item 不存在」是一句用户能懂的话，
        // 「FOREIGN KEY constraint failed」不是。
        if self.store.get(&input.work_item_id)?.is_none() {
            return Err(AppError::NotFound(format!(
                "work item `{}` is not stored",
                input.work_item_id
            )));
        }

        let run = WorkItemRun {
            id: new_run_id(),
            work_item_id: input.work_item_id,
            mode: input.mode,
            run_ref: input.run_ref,
            snapshot: RunSnapshot {
                state: input.state,
                // 与 store 的截断同一个函数：返回给调用方的对象必须与落库的那一行逐字相同，
                // 否则「面板显示 130 字、重启后 120 字」—— 两份真相源。
                label: truncate_label(&input.label),
                captured_at: now,
            },
            created_at: now,
        };
        self.store.insert_run(&run)?;
        // 执行真的起来了 ⇒ 阶段机自动走一步（design §13）。
        //
        // 这一步失败**没有补偿路径**：`RunStarted` 的触发条件是「一条 run 落库」，而落库只
        // 发生一次 —— 记上账之后不会再有第二个事件把它推到 In Progress。所以失败只记日志，
        // 不假称「下次刷新会重试」。真实后果：卡片停在原阶段，用户看得见、也能手动拖。
        if let Err(err) = self.advance_item(&run.work_item_id, StageEvent::RunStarted, now) {
            log::warn!(
                "work item `{}` recorded run `{}` but could not advance its stage: {err}",
                run.work_item_id,
                run.id
            );
        }
        Ok(run)
    }

    // ══════════════════════════════════════════════════════════════════
    // 状态机
    // ══════════════════════════════════════════════════════════════════

    /// 把一个执行事件应用到工作项的阶段上（**唯一**的自动流转入口）。
    ///
    /// 返回 `None` = 没有可走的路（已在目标之后 / 被闸门拦住 / 当前阶段不在轨上），
    /// 与「走了但目标相同」是同一件事：阶段没变。
    fn advance_item(
        &self,
        work_item_id: &str,
        event: StageEvent,
        now: i64,
    ) -> Result<Option<WorkItem>, AppError> {
        let mut item = self.require(work_item_id)?;
        let Some(target) = next_auto_stage(&Self::stage_plan(), &item.stage, event) else {
            return Ok(None);
        };
        item.stage = target;
        item.updated_at = now;
        if !self.store.update(&item)? {
            return Err(AppError::NotFound(format!(
                "work item `{work_item_id}` disappeared before it could advance"
            )));
        }
        Ok(Some(item))
    }

    // ═══════════════════════════════════════════════════════════════════
    // 内部
    // ═══════════════════════════════════════════════════════════════════

    /// 读一条必须存在的工作项。
    fn require(&self, id: &str) -> Result<WorkItem, AppError> {
        self.store
            .get(id)?
            .ok_or_else(|| AppError::NotFound(format!("work item `{id}` is not stored")))
    }

    /// `stage` 必须属于阶段轨；拒绝消息带上可选值（用户看得懂、前端不必再查一次轨）。
    ///
    /// 关联函数而不是方法：判据只与阶段轨有关，与哪个 manager 实例无关（`unused_self` 的
    /// 反面也是一条契约 —— 换掉 store 不会改变哪些 stage 合法）。
    fn require_stage(plan: &StagePlan, stage: &str) -> Result<String, AppError> {
        if plan.has_stage(stage) {
            Ok(stage.to_owned())
        } else {
            Err(AppError::InvalidInput(format!(
                "unknown stage `{stage}` (allowed: {})",
                plan.stages.join(" | ")
            )))
        }
    }
}

/// 当前时间（epoch 毫秒）。
///
/// 与 `agent::team::manager::now_millis` 同形但**不复用**：hub 域不该 import 执行域
/// （design §3.4 的单向依赖）。六行重复换掉一条跨域依赖是划算的。
fn now_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// 新工作项 id：`wi_<uuid v4>`。
fn new_work_item_id() -> String {
    format!("wi_{}", uuid::Uuid::new_v4())
}

/// 新执行记录 id：`run_<uuid v4>`。
fn new_run_id() -> String {
    format!("run_{}", uuid::Uuid::new_v4())
}

/// 线上 `priority` 文本 → 枚举。
///
/// 空串等价于「未设」：前端的 select 在「无优先级」档位传的是 `""`（`None` 在扁平参数里
/// 表示「没传这个参数」，两件事不能混）。
fn parse_priority(raw: Option<&str>) -> Result<Option<Priority>, AppError> {
    let Some(text) = raw.map(str::trim).filter(|text| !text.is_empty()) else {
        return Ok(None);
    };
    Priority::try_from(text)
        .map(Some)
        .map_err(|err| AppError::InvalidInput(err.to_string()))
}

/// 空白即「没有」（负责人 / 优先级共用的清除语义）。
fn non_empty(raw: String) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

/// 标签规范化：去空白、丢空串、保序去重。
///
/// 去重在这里而不是在 UI：同一次编辑的两次 IPC（拖拽 + 保存）会让库里出现重复标签，
/// 而列表按 `labels` 逐条出 chip —— 重复就是重复的 chip。
fn normalize_labels(labels: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(labels.len());
    for label in labels {
        let label = label.trim();
        if label.is_empty() || out.iter().any(|known| known == label) {
            continue;
        }
        out.push(label.to_owned());
    }
    out
}

/// 合法目标集合的渲染（空集合说「无」而不是留一个空串）。
fn render_targets(plan: &StagePlan, stage: &str) -> String {
    let targets = plan.neighbors(stage);
    if targets.is_empty() {
        "none".to_owned()
    } else {
        targets.join(" | ")
    }
}

/// 一次执行事件该把工作项推到哪个阶段（**纯函数**，状态机的全部判据）。
///
/// # 三条规则
///
/// 1. **只向前**（阶段序下标增大）：自动事件永不把卡片往回推 —— 回退是人的判断。
/// 2. **遇到闸门就停**：`plan.is_gated(stage)` 的阶段不得被自动离开（`Review → Done` 这类
///    「要人点头」的节点）。
/// 3. **沿途 `manual` 边可以跨过，别的自动边不行**：`Backlog --manual--> Ready --runStarted-->
///    In Progress` 里 `Backlog → Ready` 只是一次可选的人工 groom，不该拦住「跑了活」。
///    但遇到**另一类**自动边（如 `runSettled`）时必须停 —— 那说明这条路不是本事件的路。
fn next_auto_stage(plan: &StagePlan, stage: &str, event: StageEvent) -> Option<String> {
    let stages = &plan.stages;
    let start = stages.iter().position(|known| known == stage)?;
    for index in start..stages.len().saturating_sub(1) {
        if plan.is_gated(&stages[index]) {
            return None;
        }
        let edge = plan.edge(&stages[index], &stages[index + 1])?;
        if edge.driver == event.driver() {
            return Some(stages[index + 1].clone());
        }
        if edge.driver != StageDriver::Manual {
            return None;
        }
    }
    None
}

/// 一次结束**是**什么：只有「声明完成」与「失败」两种。
///
/// `Unknown` **不**算：它只说执行域里查不到了（团队被删 / 会话丢了），而不是「活干完了」。
/// 把查不到当结束，会把「用户删了一个团队」记成一次完成，阶段被自动推进验收队列。
///
/// `Queued` / `Running` / `Awaiting` 更不算 —— 执行还在跑。
const fn settles_the_run(state: RunState) -> bool {
    matches!(state, RunState::Done | RunState::Failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work_items::types::{RunMode, RunRef, RunRefKind, RunState, DEFAULT_STAGES};

    const T0: i64 = 1_700_000_000_000;

    fn manager() -> WorkItemManager {
        WorkItemManager::with_store(WorkItemStore::open_in_memory().unwrap())
    }

    fn create_input(title: &str) -> CreateWorkItem {
        CreateWorkItem {
            project_id: "p1".to_owned(),
            title: title.to_owned(),
            body: None,
            stage: None,
            priority: None,
            labels: None,
            assignee: None,
        }
    }

    fn update_input(id: &str) -> UpdateWorkItem {
        UpdateWorkItem {
            id: id.to_owned(),
            title: None,
            body: None,
            priority: None,
            labels: None,
            assignee: None,
        }
    }

    fn new_run(work_item_id: &str) -> NewRun {
        NewRun {
            work_item_id: work_item_id.to_owned(),
            mode: RunMode::Single,
            run_ref: RunRef {
                kind: RunRefKind::Session,
                id: "sess-1".to_owned(),
                sub: None,
            },
            state: RunState::Running,
            label: "空闲".to_owned(),
        }
    }

    /// 缺省的 stage 是轨首项，`created_at` 与 `updated_at` 同时刻，未设的可空字段是 `None`。
    #[test]
    fn create_defaults_to_the_first_stage() {
        let manager = manager();
        let item = manager.create_at(create_input("修个 bug"), T0).unwrap();

        assert!(
            item.id.starts_with("wi_"),
            "id 形如 wi_<uuid>，实际：{}",
            item.id
        );
        assert_eq!(item.stage, DEFAULT_STAGES[0]);
        assert_eq!(item.title, "修个 bug");
        assert_eq!(item.body, "", "缺省正文是空串而不是 NULL");
        assert_eq!(item.priority, None);
        assert!(item.labels.is_empty());
        assert_eq!(item.assignee, None);
        assert_eq!((item.created_at, item.updated_at), (T0, T0));
        assert_eq!(manager.get(&item.id).unwrap(), item, "写进去的要读得回来");
    }

    /// 空标题被拒（前后空白不算标题）。
    #[test]
    fn create_rejects_a_blank_title() {
        let manager = manager();
        let err = manager
            .create_at(create_input("   \t "), T0)
            .expect_err("空标题必须失败");
        assert!(
            matches!(err, AppError::InvalidInput(ref message) if message.contains("title")),
            "实际：{err:?}"
        );
    }

    /// 空 project_id 被拒：工作项是项目级事实，没有「不属于任何项目」的合法形态。
    #[test]
    fn create_rejects_an_empty_project_id() {
        let manager = manager();
        let mut input = create_input("T");
        input.project_id = "  ".to_owned();
        let err = manager
            .create_at(input, T0)
            .expect_err("空项目 id 必须失败");
        assert!(
            matches!(err, AppError::InvalidInput(ref message) if message.contains("project_id")),
            "实际：{err:?}"
        );
    }

    /// 未知 stage 被拒，且消息里带可选值（前端不必再拉一次阶段轨）。
    #[test]
    fn create_rejects_an_unknown_stage_listing_the_allowed_ones() {
        let manager = manager();
        let mut input = create_input("T");
        input.stage = Some("Doing".to_owned());
        let err = manager
            .create_at(input, T0)
            .expect_err("未知 stage 必须失败");
        let message = format!("{err:?}");
        assert!(message.contains("Doing"), "实际：{message}");
        for stage in DEFAULT_STAGES {
            assert!(message.contains(stage), "缺少可选值 {stage}：{message}");
        }
    }

    /// 标题 trim、标签去空白去重、优先级解析、空白负责人 → 未分配。
    #[test]
    fn create_normalises_its_inputs() {
        let manager = manager();
        let mut input = create_input("  带空白的标题  ");
        input.stage = Some(" Ready ".to_owned());
        input.priority = Some(" p1 ".to_owned());
        input.labels = Some(vec![
            " bug ".to_owned(),
            "bug".to_owned(),
            String::new(),
            "   ".to_owned(),
            "ui".to_owned(),
        ]);
        input.assignee = Some("   ".to_owned());

        let item = manager.create_at(input, T0).unwrap();
        assert_eq!(item.title, "带空白的标题");
        assert_eq!(item.stage, "Ready");
        assert_eq!(item.priority, Some(Priority::P1));
        assert_eq!(item.labels, vec!["bug".to_owned(), "ui".to_owned()]);
        assert_eq!(item.assignee, None, "空白负责人等于未分配");
    }

    /// 未知优先级文本被拒（不接受 `P0` 这种大小写变体：落库口径是小写）。
    #[test]
    fn create_rejects_an_unknown_priority() {
        let manager = manager();
        let mut input = create_input("T");
        input.priority = Some("P0".to_owned());
        let err = manager
            .create_at(input, T0)
            .expect_err("未知优先级必须失败");
        assert!(
            matches!(err, AppError::InvalidInput(ref message) if message.contains("p0")),
            "消息要列出可选值，实际：{err:?}"
        );
    }

    /// `update` 推进 `updated_at`，`created_at` 一动不动（时间戳由注入给出，不 sleep）。
    #[test]
    fn update_advances_updated_at_and_keeps_created_at() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        let mut input = update_input(&created.id);
        input.title = Some("改过的标题".to_owned());
        let updated = manager.update_at(input, T0 + 5).unwrap();

        assert_eq!(updated.created_at, T0, "创建时间是不可变的");
        assert_eq!(updated.updated_at, T0 + 5);
        assert!(created.created_at <= created.updated_at);
        assert!(created.updated_at <= updated.updated_at);
        assert_eq!(manager.get(&created.id).unwrap(), updated);
    }

    /// `update` **改不了 stage**：这是编译期事实（`UpdateWorkItem` 没有该字段），
    /// 这条用例把它钉成行为契约 —— 绕过 transition 就等于绕过流转合法性。
    #[test]
    fn update_leaves_the_stage_alone() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        let mut input = update_input(&created.id);
        input.title = Some("T2".to_owned());
        input.priority = Some("p3".to_owned());
        let updated = manager.update_at(input, T0 + 1).unwrap();

        assert_eq!(updated.stage, created.stage);
    }

    /// 不存在的 id → `NotFound`（不是静默成功，也不是 panic）。
    #[test]
    fn update_reports_not_found_for_an_unknown_id() {
        let manager = manager();
        let err = manager
            .update_at(update_input("wi_missing"), T0)
            .expect_err("未知 id 必须失败");
        assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
    }

    /// 空串 = 清空可空字段（Tauri 的扁平解码无法区分「没传」与「传了 null」）。
    #[test]
    fn update_clears_nullable_fields_with_an_empty_string() {
        let manager = manager();
        let mut input = create_input("T");
        input.priority = Some("p2".to_owned());
        input.assignee = Some("tincopper".to_owned());
        input.labels = Some(vec!["bug".to_owned()]);
        let created = manager.create_at(input, T0).unwrap();

        let mut input = update_input(&created.id);
        input.priority = Some(String::new());
        input.assignee = Some("   ".to_owned());
        input.labels = Some(Vec::new());
        let updated = manager.update_at(input, T0 + 1).unwrap();

        assert_eq!(updated.priority, None);
        assert_eq!(updated.assignee, None);
        assert!(updated.labels.is_empty());
    }

    /// 流转一次一步、可回退、且推进 `updated_at`。
    #[test]
    fn transition_walks_one_stage_at_a_time() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        let ready = manager.transition_at(&created.id, "Ready", T0 + 1).unwrap();
        assert_eq!(ready.stage, "Ready");
        assert_eq!(ready.updated_at, T0 + 1);

        let back = manager
            .transition_at(&created.id, "Backlog", T0 + 2)
            .unwrap();
        assert_eq!(
            back.stage, "Backlog",
            "回到上一阶段是合法动作（不是单向轨）"
        );

        let again = manager.transition_at(&created.id, "Ready", T0 + 3).unwrap();
        assert_eq!(again.stage, "Ready");
        assert!(again.created_at <= again.updated_at);
    }

    /// 跨阶段直跳被拒，消息里带当前 stage 与合法目标集合。
    #[test]
    fn transition_rejects_a_skipped_stage_with_the_allowed_targets() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        let err = manager
            .transition_at(&created.id, "Review", T0 + 1)
            .expect_err("跨阶段必须失败");
        let message = format!("{err:?}");
        assert!(
            message.contains("Backlog"),
            "当前 stage 必须在消息里：{message}"
        );
        assert!(
            message.contains("(allowed: Ready)"),
            "合法目标集合必须是相邻的那一个：{message}"
        );
        assert_eq!(
            manager.get(&created.id).unwrap().stage,
            DEFAULT_STAGES[0],
            "被拒的流转不得改库"
        );
    }

    /// 未知目标 / 原地不动都按非法流转拒绝。
    #[test]
    fn transition_rejects_unknown_and_identical_targets() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        let err = manager
            .transition_at(&created.id, "Nope", T0 + 1)
            .expect_err("未知 stage 必须失败");
        assert!(matches!(err, AppError::InvalidInput(_)));

        let err = manager
            .transition_at(&created.id, DEFAULT_STAGES[0], T0 + 2)
            .expect_err("原地不动不是流转");
        assert!(matches!(err, AppError::InvalidInput(_)));
    }

    /// 不存在的 id → `NotFound`。
    #[test]
    fn transition_reports_not_found_for_an_unknown_id() {
        let manager = manager();
        let err = manager
            .transition_at("wi_missing", "Ready", T0)
            .expect_err("未知 id 必须失败");
        assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
    }

    /// 删除：第一次成功，第二次 `NotFound`（幂等被拒绝，不是静默成功）。
    #[test]
    fn delete_reports_not_found_on_the_second_call() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        manager.delete(&created.id).unwrap();
        let err = manager.delete(&created.id).expect_err("重复删除必须失败");
        assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
    }

    /// 执行记录必须挂在存在的工作项上，且指针 + 快照原样落库。
    #[test]
    fn record_run_persists_the_pointer_and_the_snapshot() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        let run = manager.record_run_at(new_run(&created.id), T0 + 7).unwrap();
        assert!(run.id.starts_with("run_"), "id 形如 run_<uuid>：{}", run.id);
        assert_eq!(run.work_item_id, created.id);
        assert_eq!(run.mode, RunMode::Single);
        assert_eq!(run.run_ref.kind, RunRefKind::Session);
        assert_eq!(run.snapshot.state, RunState::Running);
        assert_eq!(run.snapshot.captured_at, T0 + 7, "快照时间 = 记录时间");
        assert_eq!(manager.runs(&created.id).unwrap(), vec![run]);
    }

    /// 不存在的父项 → `NotFound`（而不是外键的英文报错）。
    #[test]
    fn record_run_reports_not_found_for_an_unknown_work_item() {
        let manager = manager();
        let err = manager
            .record_run_at(new_run("wi_missing"), T0)
            .expect_err("未知工作项必须失败");
        assert!(
            matches!(err, AppError::NotFound(ref message) if message.contains("wi_missing")),
            "实际：{err:?}"
        );
    }

    /// 快照文案被截到边界，且**返回对象与落库那一行逐字相同**（两份真相源的反例）。
    #[test]
    fn record_run_truncates_the_label_and_returns_what_it_stored() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        let mut input = new_run(&created.id);
        input.label = "空闲 ⚠ 未声明".repeat(40);
        let returned = manager.record_run_at(input, T0).unwrap();

        assert_eq!(
            returned.snapshot.label.chars().count(),
            crate::work_items::types::RUN_LABEL_MAX_CHARS
        );
        assert_eq!(manager.runs(&created.id).unwrap(), vec![returned]);
    }

    /// 没有执行记录的工作项返回空列表，且删除后同样是空（不报错）。
    #[test]
    fn runs_of_an_unknown_work_item_are_empty() {
        let manager = manager();
        assert!(manager.runs("wi_missing").unwrap().is_empty());

        let created = manager.create_at(create_input("T"), T0).unwrap();
        manager.record_run_at(new_run(&created.id), T0 + 1).unwrap();
        manager.delete(&created.id).unwrap();
        assert!(
            manager.runs(&created.id).unwrap().is_empty(),
            "父项删掉后执行记录必须一起消失（CASCADE）"
        );
    }

    /// 阶段轨的唯一来源：命令与判定读的是同一份。
    #[test]
    fn the_stage_plan_is_a_single_source() {
        let plan = WorkItemManager::stage_plan();
        assert_eq!(plan.stages, DEFAULT_STAGES.map(str::to_owned).to_vec());
        assert!(plan.can_transition("Ready", "In Progress"));
    }

    /// 时间戳的真实来源不会悄悄退回 1970（`SystemTime` 早于 epoch 时才退 0）。
    #[test]
    fn now_millis_keeps_the_epoch_zero_as_an_unreachable_fallback() {
        assert!(now_millis() > 0);
    }

    /// team 记录能落库：`mode = team` + `ref.kind = team` 由**独立**写入方（应用组合根）
    /// 提交，manager 不做档位政策（那是命令入口的事）。
    #[test]
    fn a_team_run_is_stored_with_its_team_pointer() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();

        let run = manager
            .record_run_at(
                NewRun {
                    work_item_id: created.id.clone(),
                    mode: RunMode::Team,
                    run_ref: RunRef {
                        kind: RunRefKind::Team,
                        id: "tm_1".to_owned(),
                        sub: None,
                    },
                    state: RunState::Running,
                    label: "refactor".to_owned(),
                },
                T0 + 1,
            )
            .unwrap();

        assert_eq!(run.mode, RunMode::Team);
        assert_eq!(run.run_ref.kind, RunRefKind::Team);
        assert_eq!(run.run_ref.id, "tm_1");
        assert_eq!(manager.run(&run.id).unwrap(), run, "按 id 读得回同一行");
    }

    /// 刷新只改快照三列（档位 / 指针 / 创建时间原样），且把 `capturedAt` 推到注入的“现在”。
    #[test]
    fn refreshing_a_run_updates_only_the_snapshot() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();
        let original = manager.record_run_at(new_run(&created.id), T0 + 1).unwrap();

        let refreshed = manager
            .refresh_run_at(&original.id, RunState::Done, "3/3 done", T0 + 99)
            .unwrap();

        assert_eq!(refreshed.mode, original.mode);
        assert_eq!(refreshed.run_ref, original.run_ref);
        assert_eq!(refreshed.created_at, original.created_at);
        assert_eq!(refreshed.snapshot.state, RunState::Done);
        assert_eq!(refreshed.snapshot.label, "3/3 done");
        assert_eq!(refreshed.snapshot.captured_at, T0 + 99);
        assert_eq!(manager.runs(&created.id).unwrap(), vec![refreshed]);
    }

    /// 刷一条不存在的记录是 `NotFound`（不是静默成功，也不是 `Unknown`）。
    #[test]
    fn refreshing_a_missing_run_is_not_found() {
        let manager = manager();
        let err = manager
            .refresh_run_at("run_missing", RunState::Running, "x", T0)
            .expect_err("未知记录必须失败");
        assert!(
            matches!(err, AppError::NotFound(ref message) if message.contains("run_missing")),
            "实际：{err:?}"
        );
    }

    /// 刷新同样截断 `label`：返回给调用方的对象与落库那一行逐字相同（不出现
    /// 「面板 130 字、重启后 120 字」两份真相源）。
    #[test]
    fn refreshing_truncates_the_label_like_the_insert_does() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();
        let original = manager.record_run_at(new_run(&created.id), T0 + 1).unwrap();

        let long = "长".repeat(crate::work_items::types::RUN_LABEL_MAX_CHARS + 10);
        let refreshed = manager
            .refresh_run_at(&original.id, RunState::Running, &long, T0 + 2)
            .unwrap();

        assert_eq!(
            refreshed.snapshot.label.chars().count(),
            crate::work_items::types::RUN_LABEL_MAX_CHARS
        );
        assert_eq!(manager.run(&original.id).unwrap(), refreshed);
    }

    /// 父项删掉后按 id 读那条记录是 `NotFound`（CASCADE 之后不得返回旧值）。
    #[test]
    fn a_run_vanishes_with_its_work_item() {
        let manager = manager();
        let created = manager.create_at(create_input("T"), T0).unwrap();
        let run = manager.record_run_at(new_run(&created.id), T0 + 1).unwrap();
        manager.delete(&created.id).unwrap();

        let err = manager
            .run(&run.id)
            .expect_err("父项删掉后记录必须一起消失");
        assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
    }

    // ══════════════════════════════════════════════════════════════════
    // 阶段机（design §13）
    // ══════════════════════════════════════════════════════════════════

    /// 缺省轨的驱动表与闸门：只有 `Review` 要人确认，其余向前推进由执行事件驱动。
    #[test]
    fn the_default_plan_declares_drivers_and_gates() {
        let plan = WorkItemManager::stage_plan();
        let driver = |from: &str, to: &str| plan.edge(from, to).map(|edge| edge.driver);

        assert_eq!(
            driver("Ready", "In Progress"),
            Some(StageDriver::RunStarted)
        );
        assert_eq!(
            driver("In Progress", "Review"),
            Some(StageDriver::RunSettled)
        );
        assert_eq!(driver("Backlog", "Ready"), Some(StageDriver::Manual));
        assert_eq!(driver("Review", "Done"), Some(StageDriver::Manual));
        // 回退边一律人工：自动把卡片往回推等于替用户否定自己刚才的判断。
        assert_eq!(driver("In Progress", "Ready"), Some(StageDriver::Manual));
        assert!(plan.is_gated("Review"));
        assert!(!plan.is_gated("In Progress"));
    }

    /// 自定义轨（`from_stages`）默认全人工、无闸门：自动流转必须显式声明。
    #[test]
    fn a_custom_plan_has_no_automatic_edges() {
        let plan = StagePlan::from_stages(vec!["Todo".to_owned(), "Doing".to_owned()]);

        assert!(
            plan.transitions
                .iter()
                .all(|edge| edge.driver == StageDriver::Manual),
            "未声明的边不得自带自动驱动"
        );
        assert!(plan.gates.is_empty());
        assert_eq!(next_auto_stage(&plan, "Todo", StageEvent::RunStarted), None);
    }

    /// `Ready` 上记一条执行记录 ⇒ 自动进 `In Progress`（执行真的起来了）。
    #[test]
    fn recording_a_run_advances_ready_to_in_progress() {
        let manager = manager();
        let mut input = create_input("T");
        input.stage = Some("Ready".to_owned());
        let item = manager.create_at(input, T0).unwrap();

        manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

        assert_eq!(manager.get(&item.id).unwrap().stage, "In Progress");
    }

    /// 从 `Backlog` 直接跑：`Backlog → Ready` 只是可选的人工 groom，不该拦住「跑了活」。
    #[test]
    fn run_started_crosses_a_manual_groom_edge() {
        let manager = manager();
        let item = manager.create_at(create_input("T"), T0).unwrap();
        assert_eq!(item.stage, DEFAULT_STAGES[0], "新建默认在首项");

        manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

        assert_eq!(manager.get(&item.id).unwrap().stage, "In Progress");
    }

    /// 执行结束 ⇒ 自动落到闸门阶段 `Review`（「跑完了，去看」）。
    #[test]
    fn run_settled_lands_on_the_review_gate() {
        let manager = manager();
        let mut input = create_input("T");
        input.stage = Some("Ready".to_owned());
        let item = manager.create_at(input, T0).unwrap();
        let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

        manager
            .refresh_run_at(&run.id, RunState::Done, "done", T0 + 2)
            .unwrap();

        let advanced = manager.get(&item.id).unwrap();
        assert_eq!(advanced.stage, "Review");
        assert_eq!(advanced.updated_at, T0 + 2, "推进也要刷新 updated_at");
    }

    /// **`unknown` 不是「执行结束」**：它只说执行域里查不到了（团队被删 / 会话丢了）。
    ///
    /// 把查不到当结束，会把「用户删了一个团队」记成「活干完了」，阶段被自动推到 Review
    /// —— 一条从未完成的执行就这样进了验收队列。
    #[test]
    fn an_unknown_refresh_does_not_settle_the_run() {
        let manager = manager();
        let mut input = create_input("T");
        input.stage = Some("Ready".to_owned());
        let item = manager.create_at(input, T0).unwrap();
        let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

        manager
            .refresh_run_at(&run.id, RunState::Unknown, "no longer available", T0 + 2)
            .unwrap();

        assert_eq!(
            manager.get(&item.id).unwrap().stage,
            "In Progress",
            "查不到 ≠ 结束了：不得自动推进"
        );
    }

    /// 失败**是**一次结束：落到 Review 闸门让人看一眼（不是替用户宣布完成）。
    #[test]
    fn a_failed_refresh_settles_the_run() {
        let manager = manager();
        let mut input = create_input("T");
        input.stage = Some("Ready".to_owned());
        let item = manager.create_at(input, T0).unwrap();
        let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

        manager
            .refresh_run_at(&run.id, RunState::Failed, "failed", T0 + 2)
            .unwrap();

        assert_eq!(manager.get(&item.id).unwrap().stage, "Review");
    }

    /// `Review` 是闸门：自动事件**不得**把它推走，「真的做完了」只能由人说。
    #[test]
    fn a_gated_stage_is_never_left_automatically() {
        let manager = manager();
        let mut input = create_input("T");
        input.stage = Some("Review".to_owned());
        let item = manager.create_at(input, T0).unwrap();

        let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();
        assert_eq!(
            manager.get(&item.id).unwrap().stage,
            "Review",
            "重跑不离开闸门"
        );

        manager
            .refresh_run_at(&run.id, RunState::Done, "done", T0 + 2)
            .unwrap();
        assert_eq!(manager.get(&item.id).unwrap().stage, "Review");
    }

    /// `runSettled` 不得跨过另一类自动边（`Backlog` 上收到一个「结束」没有可走的路）。
    #[test]
    fn a_settle_event_does_not_cross_a_start_edge() {
        let plan = WorkItemManager::stage_plan();
        assert_eq!(
            next_auto_stage(&plan, DEFAULT_STAGES[0], StageEvent::RunSettled),
            None
        );
    }

    /// 同一终态重复刷新只推进一次（`refresh_run_at` 只在「首次进终态」时驱动机器）。
    #[test]
    fn settling_a_run_twice_advances_only_once() {
        let manager = manager();
        let mut input = create_input("T");
        input.stage = Some("Ready".to_owned());
        let item = manager.create_at(input, T0).unwrap();
        let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

        manager
            .refresh_run_at(&run.id, RunState::Done, "done", T0 + 2)
            .unwrap();
        let once = manager.get(&item.id).unwrap();
        manager
            .refresh_run_at(&run.id, RunState::Done, "done", T0 + 3)
            .unwrap();
        let twice = manager.get(&item.id).unwrap();

        assert_eq!(twice.stage, once.stage);
        assert_eq!(twice.updated_at, once.updated_at, "重复报告不得再写一次");
    }

    /// 非终态刷新（`running` → `awaiting`）不推进阶段：执行还在跑。
    #[test]
    fn a_running_refresh_does_not_advance_the_stage() {
        let manager = manager();
        let mut input = create_input("T");
        input.stage = Some("Ready".to_owned());
        let item = manager.create_at(input, T0).unwrap();
        let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

        manager
            .refresh_run_at(&run.id, RunState::Awaiting, "waiting", T0 + 2)
            .unwrap();

        assert_eq!(manager.get(&item.id).unwrap().stage, "In Progress");
    }
}
