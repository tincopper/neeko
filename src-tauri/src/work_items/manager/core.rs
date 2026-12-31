use super::support::{
    new_run_id, new_work_item_id, next_auto_stage, non_empty, normalize_labels, parse_priority,
    render_targets, settles_the_run,
};
use crate::common::error::AppError;
use crate::common::utils::time::now_millis;
use crate::work_items::store::WorkItemStore;
use crate::work_items::types::{
    truncate_label, CreateWorkItem, NewRun, RunSnapshot, RunState, StageDriver, StagePlan,
    UpdateWorkItem, WorkItem, WorkItemRun,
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
    pub(super) const fn driver(self) -> StageDriver {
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

    pub(super) fn create_at(&self, input: CreateWorkItem, now: i64) -> Result<WorkItem, AppError> {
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

    pub(super) fn update_at(&self, input: UpdateWorkItem, now: i64) -> Result<WorkItem, AppError> {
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

    pub(super) fn transition_at(&self, id: &str, to: &str, now: i64) -> Result<WorkItem, AppError> {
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

    pub(super) fn refresh_run_at(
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

    pub(super) fn record_run_at(&self, input: NewRun, now: i64) -> Result<WorkItemRun, AppError> {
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
