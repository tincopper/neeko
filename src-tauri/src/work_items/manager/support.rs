use super::core::StageEvent;
use crate::common::error::AppError;
use crate::work_items::types::{Priority, RunState, StageDriver, StagePlan};

/// 新工作项 id：`wi_<uuid v4>`。
pub(super) fn new_work_item_id() -> String {
    format!("wi_{}", uuid::Uuid::new_v4())
}

/// 新执行记录 id：`run_<uuid v4>`。
pub(super) fn new_run_id() -> String {
    format!("run_{}", uuid::Uuid::new_v4())
}

/// 线上 `priority` 文本 → 枚举。
///
/// 空串等价于「未设」：前端的 select 在「无优先级」档位传的是 `""`（`None` 在扁平参数里
/// 表示「没传这个参数」，两件事不能混）。
pub(super) fn parse_priority(raw: Option<&str>) -> Result<Option<Priority>, AppError> {
    let Some(text) = raw.map(str::trim).filter(|text| !text.is_empty()) else {
        return Ok(None);
    };
    Priority::try_from(text)
        .map(Some)
        .map_err(|err| AppError::InvalidInput(err.to_string()))
}

/// 空白即「没有」（负责人 / 优先级共用的清除语义）。
pub(super) fn non_empty(raw: String) -> Option<String> {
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
pub(super) fn normalize_labels(labels: Vec<String>) -> Vec<String> {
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
pub(super) fn render_targets(plan: &StagePlan, stage: &str) -> String {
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
pub(super) fn next_auto_stage(plan: &StagePlan, stage: &str, event: StageEvent) -> Option<String> {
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
pub(super) const fn settles_the_run(state: RunState) -> bool {
    matches!(state, RunState::Done | RunState::Failed)
}
